import {
  compileNodeContext,
  parseOrchestratorIntent,
  type EventBusPort,
  type TaskRepository,
} from '@orkeva/core';
import type { ChatActionCard, ChatMessage, SendChatMessageRequest } from '@orkeva/shared';
import type { GraphService } from './graph-service.js';
import type { ProjectService } from './project-service.js';

export class ChatOrchestratorService {
  constructor(
    private readonly taskRepo: TaskRepository,
    private readonly projectService: ProjectService,
    private readonly graphService: GraphService,
    private readonly eventBus: EventBusPort,
  ) {}

  public async sendMessage(
    taskId: string,
    input: SendChatMessageRequest,
  ): Promise<{ userMessage: ChatMessage; assistantMessage: ChatMessage }> {
    const task = this.taskRepo.getById(taskId);
    if (!task) throw new Error('Task not found');

    const now = Date.now();
    const userMessage: ChatMessage = {
      id: `msg_${now.toString(36)}_u_${Math.random().toString(36).slice(2, 5)}`,
      taskId,
      role: 'user',
      content: input.content.trim(),
      attachments: input.attachments ?? [],
      actionCards: [],
      createdAt: now,
    };
    this.taskRepo.appendMessage(userMessage);
    this.eventBus.emit({ type: 'chat.message', taskId, timestamp: now, message: userMessage });

    if (task.title === '新任务') {
      const autoTitle =
        userMessage.content.length > 28
          ? `${userMessage.content.slice(0, 28)}…`
          : userMessage.content;
      const updated = {
        ...task,
        title: autoTitle,
        model: input.model !== undefined ? input.model : task.model,
        updatedAt: now,
      };
      this.taskRepo.save(updated);
      this.eventBus.emit({ type: 'task.updated', timestamp: now, task: updated });
    }

    const project = task.projectId ? await this.projectService.getProject(task.projectId) : null;
    const graph = this.graphService.getGraph(taskId);
    const runs = this.graphService.getRuns(taskId);
    const intent = parseOrchestratorIntent(userMessage.content, graph, {
      selectedNodeId: input.selectedNodeId,
    });

    let replyContent = '';
    const actionCards: ChatActionCard[] = [];
    const model = input.model || task.model || '';

    switch (intent.kind) {
      case 'plan_new_graph': {
        replyContent = `已创建执行图并开始运行。`;
        actionCards.push({
          id: `card_${Date.now().toString(36)}`,
          kind: 'graph_planned',
          title: '已启动执行图',
          detail: intent.goal.slice(0, 48),
          targetNodeIds: ['n_goal', 'n_explore'],
          targetEdgeIds: [],
        });
        void this.graphService.planAndExecute(
          taskId,
          intent.goal,
          project?.repoPath ?? process.cwd(),
          model,
        );
        break;
      }

      case 'set_edge_mode': {
        const targetNode = graph?.nodes.find((n) => n.id === intent.targetNodeId);
        const incoming = graph?.edges.filter((e) => e.target === intent.targetNodeId) ?? [];
        if (incoming.length === 0 || !targetNode) {
          replyContent = '当前目标节点没有上游连线。';
        } else {
          const updatedIds: string[] = [];
          for (const edge of incoming) {
            this.graphService.updateEdge(taskId, edge.id, { payloadMode: intent.mode });
            updatedIds.push(edge.id);
          }
          const freshGraph = this.graphService.getGraph(taskId);
          const compiled = freshGraph
            ? compileNodeContext(freshGraph, targetNode.id, this.graphService.getRuns(taskId))
            : null;
          replyContent = `已将「${targetNode.title}」的 ${updatedIds.length} 条入边切换为 ${intent.mode}${
            compiled ? `（约 ${compiled.totalTokens} tok）` : ''
          }，受影响的下游节点已标记为过时。`;
          actionCards.push({
            id: `card_${Date.now().toString(36)}`,
            kind: 'edge_updated',
            title: `入边模式 → ${intent.mode}`,
            detail: targetNode.title,
            targetNodeIds: [targetNode.id],
            targetEdgeIds: updatedIds,
            payloadMode: intent.mode,
          });
        }
        break;
      }

      case 'disconnect_edge': {
        const targetNode = graph?.nodes.find((n) => n.id === intent.targetNodeId);
        const incoming = graph?.edges.filter((e) => e.target === intent.targetNodeId) ?? [];
        const edgeToCut = incoming[incoming.length - 1];
        if (!edgeToCut || !targetNode) {
          replyContent = '未找到可断开的上游连线。';
        } else {
          const sourceNode = graph?.nodes.find((n) => n.id === edgeToCut.source);
          this.graphService.deleteEdge(taskId, edgeToCut.id);
          replyContent = `已断开「${sourceNode?.title ?? edgeToCut.source}」到「${targetNode.title}」的上下文连线。`;
          actionCards.push({
            id: `card_${Date.now().toString(36)}`,
            kind: 'edge_deleted',
            title: '已断开上下文连线',
            detail: `${sourceNode?.title ?? edgeToCut.source} → ${targetNode.title}`,
            targetNodeIds: [targetNode.id],
            targetEdgeIds: [],
          });
        }
        break;
      }

      case 'fork_node': {
        const targetNode = graph?.nodes.find((n) => n.id === intent.nodeId);
        const forked = await this.graphService.forkNode(taskId, intent.nodeId, intent.label);
        if (!forked || !targetNode) {
          replyContent = '未找到可分叉的节点。';
        } else {
          replyContent = `已从「${targetNode.title}」分叉出并行节点「${forked.title}」。`;
          actionCards.push({
            id: `card_${Date.now().toString(36)}`,
            kind: 'node_forked',
            title: forked.title,
            detail: `分叉自 ${targetNode.title}`,
            targetNodeIds: [forked.id],
            targetEdgeIds: [],
          });
        }
        break;
      }

      case 'rerun_node': {
        const targetNode = graph?.nodes.find((n) => n.id === intent.nodeId);
        if (!targetNode) {
          replyContent = '未找到可重跑的节点。';
        } else {
          void this.graphService.rerunNode(taskId, targetNode.id);
          replyContent = `已按最新入边上下文触发「${targetNode.title}」重新运行。`;
          actionCards.push({
            id: `card_${Date.now().toString(36)}`,
            kind: 'node_rerun',
            title: `重跑 · ${targetNode.title}`,
            detail: '重新编译入边上下文',
            targetNodeIds: [targetNode.id],
            targetEdgeIds: [],
          });
        }
        break;
      }

      case 'add_node': {
        const parent = graph?.nodes.find((n) => n.id === intent.parentNodeId);
        const created = await this.graphService.appendNode(taskId, intent.parentNodeId, {
          title: intent.title,
          prompt: intent.prompt,
          type: intent.nodeType,
          payloadMode: parent?.type === 'code' ? 'diff' : 'summary',
        });
        if (!created || !parent) {
          replyContent = '未找到父节点。';
        } else {
          replyContent = `已在「${parent.title}」后添加节点「${created.title}」。`;
          actionCards.push({
            id: `card_${Date.now().toString(36)}`,
            kind: 'node_added',
            title: created.title,
            detail: `上游：${parent.title}`,
            targetNodeIds: [created.id],
            targetEdgeIds: [],
          });
        }
        break;
      }

      case 'pause_graph': {
        this.graphService.pause(taskId);
        replyContent = '已暂停执行图。';
        actionCards.push({
          id: `card_${Date.now().toString(36)}`,
          kind: 'graph_paused',
          title: '已暂停',
          detail: '等待继续指令',
          targetNodeIds: [],
          targetEdgeIds: [],
        });
        break;
      }

      case 'resume_graph': {
        this.graphService.resume(taskId);
        replyContent = '已恢复执行图运行。';
        actionCards.push({
          id: `card_${Date.now().toString(36)}`,
          kind: 'graph_resumed',
          title: '已恢复运行',
          detail: '继续推进未完成节点',
          targetNodeIds: [],
          targetEdgeIds: [],
        });
        break;
      }

      case 'explain_graph': {
        if (!graph) {
          replyContent = '当前任务尚无执行图。';
        } else {
          const focus = intent.focusNodeId
            ? graph.nodes.find((n) => n.id === intent.focusNodeId)
            : graph.nodes.find((n) => n.status === 'failed') ?? graph.nodes[graph.nodes.length - 1];
          const compiled = focus ? compileNodeContext(graph, focus.id, runs) : null;
          replyContent = focus
            ? `节点「${focus.title}」当前状态为 ${focus.status}。${focus.artifact?.summary ?? focus.prompt}${
                compiled && compiled.slices.length > 0
                  ? `\n入边上下文共 ${compiled.slices.length} 条（${compiled.totalTokens} tok）：${compiled.slices
                      .map((s) => `${s.sourceTitle} [${s.mode}]`)
                      .join('、')}。`
                  : ''
              }`
            : `当前执行图包含 ${graph.nodes.length} 个节点与 ${graph.edges.length} 条连线。`;
          if (focus) {
            actionCards.push({
              id: `card_${Date.now().toString(36)}`,
              kind: 'analysis',
              title: focus.title,
              detail: compiled ? `${compiled.slices.length} 条入边 · ${compiled.totalTokens} tok` : focus.status,
              targetNodeIds: [focus.id],
              targetEdgeIds: [],
            });
          }
        }
        break;
      }

      case 'assist': {
        replyContent = `已记录你的说明：「${intent.message}」。如需直接修改当前执行图，可以告诉我目标节点或连线的具体调整动作。`;
        break;
      }
    }

    const assistantTs = Date.now();
    const assistantMessage: ChatMessage = {
      id: `msg_${assistantTs.toString(36)}_a_${Math.random().toString(36).slice(2, 5)}`,
      taskId,
      role: 'assistant',
      content: replyContent,
      attachments: [],
      actionCards,
      model: model || undefined,
      createdAt: assistantTs,
    };
    this.taskRepo.appendMessage(assistantMessage);
    this.eventBus.emit({ type: 'chat.message', taskId, timestamp: assistantTs, message: assistantMessage });

    return { userMessage, assistantMessage };
  }
}
