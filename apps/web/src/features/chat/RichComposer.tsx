import { ChatStopButton, ChatStopFeedback } from './ChatStopAction';
import { chatGenerationBusy, useChatGenerationControl } from './chat-turn-control';
import { AssetImage } from '../../components/ui/AssetImage';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { attachmentLimitViolation, CHAT_ATTACHMENT_LIMITS, type ChatAttachment, type ChatAttachmentKind, type Project, type TaskSummary, type ToolNodeKind } from '@orkeva/shared';
import {
  ArrowUp,
  AtSign,
  ChevronDown,
  Compass,
  FilePlus2,
  Folder,
  FolderOpen,
  GitBranch,
  Globe,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  PenTool,
  Plus,
  Search,
  Sparkles,
  Terminal,
  Workflow,
  Wrench,
  X,
} from 'lucide-react';
import { MenuSurface, type MenuInitialFocus } from '../../components/ui/MenuSurface';
import { useAnchoredPopover } from '../../components/ui/anchored-popover';
import { stopPopupEvent, useComboboxResults } from '../../components/ui/combobox-results';
import { useScopedSearch } from '../../components/ui/scoped-search-resource';
import { readProjectFileSearch } from '../../services/project-file-search';
import { ModelSelect } from '../../components/ui/ModelSelect';
import { plainEditorEnterDecision, useEditorComposition } from '../../components/ui/editor-composition';
import { hasOpenDialogs, hasOpenPopovers } from '../../components/ui/dialog-layer';
import { useFixedEditorConfirmation } from '../../components/ui/use-fixed-editor-confirmation';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { ExecutionModeFeedback } from '../../components/ui/ExecutionModeFeedback';
import { ActionButton, ContextActionGroup, IconButton } from '../../components/ui/ActionButton';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProviderStore } from '../../stores/providerStore';
import { useProjectStore } from '../../stores/projectStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useTaskStore } from '../../stores/taskStore';
import { chooseFile } from '../../subsystems/file-chooser';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { ProviderResourceFeedback } from '../../subsystems/providers/ProviderResourceFeedback';
import { useModelCatalog } from '../../subsystems/providers/useModelCatalog';
import { captureChatNode, resolveChatNode } from './chat-node-reference';
import { configuredComposerModels, isTaskPlayback, resolveComposerModel, resolveTaskProject } from './composer-model';
import { ReasoningEffortPicker } from './ReasoningEffortPicker';
import type { OrdinaryRetry, OrdinarySendResult } from './ordinary-send';
import { createComposerDrafts, draftForTask, hasDraftContent, payloadAttachments, taskComposerDrafts, taskComposerOwner, useComposerField, type ComposerDrafts, type DraftAttachment, type ComposerModeHint, type RetainedComposerDraft } from './composer-draft';
import { isChatTaskInstanceConflicted, useChatTaskInstanceConflict } from './chat-task-instance-conflict';
import { ComposerProjectPicker } from './ComposerProjectPicker';
import { DraftAttachmentChip } from './DraftAttachmentChip';
import './composer-controls.css';

export type { ComposerModeHint } from './composer-draft';

interface ExecutionModeOption {
  id: 'autopilot' | 'plan_first';
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
  icon: typeof Sparkles;
}

const EXECUTION_MODES: ExecutionModeOption[] = [
  {
    id: 'autopilot',
    labelZh: '自动执行',
    labelEn: 'Autopilot',
    descZh: '简单问题直接回答，复杂任务自动建图推进',
    descEn: 'Reply directly or auto-orchestrate on the live graph',
    icon: Sparkles,
  },
  {
    id: 'plan_first',
    labelZh: '先审图再执行',
    labelEn: 'Plan first',
    descZh: '先在画布规划节点方案，确认后再开始运行',
    descEn: 'Propose the graph plan on canvas and wait for approval',
    icon: Compass,
  },
];

interface SlashCommandItem {
  id: string;
  cmd: string;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
  icon: typeof Compass;
  modeHint?: ComposerModeHint;
  executionMode?: 'autopilot' | 'plan_first';
  action?: 'open_canvas' | 'tool_terminal' | 'tool_browser' | 'tool_database';
}

const SLASH_COMMANDS: SlashCommandItem[] = [
  {
    id: 'plan',
    cmd: '/plan',
    labelZh: '先审图再执行',
    labelEn: 'Plan first',
    descZh: '切换为计划模式，规划节点后等你确认',
    descEn: 'Switch to plan-first mode before running nodes',
    icon: Compass,
    executionMode: 'plan_first',
  },
  {
    id: 'auto',
    cmd: '/auto',
    labelZh: '自动执行',
    labelEn: 'Autopilot',
    descZh: '恢复自动编排与推进执行',
    descEn: 'Switch back to autonomous execution',
    icon: Sparkles,
    executionMode: 'autopilot',
  },
  {
    id: 'explore',
    cmd: '/explore',
    labelZh: '深度探索代码',
    labelEn: 'Deep explore',
    descZh: '本次以只读方式深度梳理架构与核心路径',
    descEn: 'Read-only deep dive into codebase architecture',
    icon: Search,
    modeHint: 'explore',
  },
  {
    id: 'review',
    cmd: '/review',
    labelZh: '代码审查',
    labelEn: 'Code review',
    descZh: '本次重点审查代码改动与潜在边界缺陷',
    descEn: 'Audit changes or modules for bugs and regressions',
    icon: Wrench,
    modeHint: 'review',
  },
  {
    id: 'write',
    cmd: '/write',
    labelZh: '画布创作文档',
    labelEn: 'Canvas document',
    descZh: '在画布生成可阅读与编辑的文档实体卡',
    descEn: 'Create an editable Markdown document artifact card',
    icon: PenTool,
    modeHint: 'write',
  },
  {
    id: 'image',
    cmd: '/image',
    labelZh: '生成图像',
    labelEn: 'Create image',
    descZh: '在画布生成高清图像实体卡并支持迭代',
    descEn: 'Generate a native image artifact card on the canvas',
    icon: ImageIcon,
    modeHint: 'image_gen',
  },
  {
    id: 'terminal',
    cmd: '/terminal',
    labelZh: '添加实时终端',
    labelEn: 'Add terminal node',
    descZh: '在画布上创建常驻交互终端工具节点',
    descEn: 'Open a live interactive terminal node on the canvas',
    icon: Terminal,
    action: 'tool_terminal',
  },
  {
    id: 'browser',
    cmd: '/browser',
    labelZh: '添加内置浏览器',
    labelEn: 'Add browser node',
    descZh: '在画布上创建可预览本地服务的浏览器节点',
    descEn: 'Open a live preview browser node on the canvas',
    icon: Globe,
    action: 'tool_browser',
  },
  {
    id: 'canvas',
    cmd: '/canvas',
    labelZh: '切换到活图画布',
    labelEn: 'Switch to canvas',
    descZh: '直接进入画布手动编排节点与工具',
    descEn: 'Open the visual graph canvas directly',
    icon: Workflow,
    action: 'open_canvas',
  },
];

const HINT_META: Record<ComposerModeHint, { zh: string; en: string; icon: typeof Search }> = {
  explore: { zh: '深度探索', en: 'Explore', icon: Search },
  review: { zh: '代码审查', en: 'Review', icon: Wrench },
  write: { zh: '创作文档', en: 'Document', icon: PenTool },
  image_gen: { zh: '生成图像', en: 'Image', icon: ImageIcon },
};

interface PlusMenuItem {
  id: string;
  labelZh: string;
  labelEn: string;
  descZh?: string;
  descEn?: string;
  keywords: string[];
  icon: typeof ImagePlus;
  onTrigger: () => void;
}

export async function chooseComposerAttachments(imagesOnly: boolean, returnFocus: HTMLElement | null, signal: AbortSignal, remaining: Readonly<Record<ChatAttachmentKind, number>> = CHAT_ATTACHMENT_LIMITS) {
  const maxFiles = imagesOnly ? remaining.image : Math.min(CHAT_ATTACHMENT_LIMITS.file, remaining.file + remaining.image);
  if (!maxFiles) return { status: 'error', reason: 'too-many' } as const;
  return chooseFile({
    kind: 'open-files',
    accept: imagesOnly ? ['image/*'] : undefined,
    multiple: true,
    maxFiles,
    maxFileBytes: 25 * 1024 * 1024, // Match the task asset endpoint's cap.
    returnFocus,
  }, { signal });
}

export function chooseComposerProjectFile(projectId: string, returnFocus: HTMLElement | null, signal: AbortSignal, suggestedRelativePath?: string) {
  return chooseFile({ kind: 'project-file', projectId, returnFocus, suggestedRelativePath }, { signal });
}

const TEXT_LIKE_EXT =
  /\.(txt|md|markdown|json|yaml|yml|toml|ini|env|xml|csv|tsv|ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|c|cc|cpp|h|hpp|cs|rb|php|sh|ps1|sql|html|css|scss|less|vue|svelte|cj)$/i;

interface AnchorPos {
  left: number;
  top?: number;
  bottom?: number;
}

function computePopoverAnchor(
  btn: HTMLElement | null,
  menuWidth: number,
  estimatedHeight: number,
  align: 'left' | 'right' = 'left',
): AnchorPos | null {
  const rect = btn?.getBoundingClientRect();
  if (!rect) return null;
  const gap = 8;
  const spaceBelow = window.innerHeight - rect.bottom - gap - 12;
  const spaceAbove = rect.top - gap - 12;
  const openUp = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
  const rawLeft = align === 'right' ? rect.right - menuWidth : rect.left;
  const left = Math.max(10, Math.min(rawLeft, window.innerWidth - menuWidth - 10));

  if (openUp) {
    return { left, bottom: window.innerHeight - rect.top + gap };
  }
  return { left, top: rect.bottom + gap };
}

export interface ComposerSubmitPayload {
  content: string;
  model: string;
  reasoningEffort?: string;
  executionMode?: 'autopilot' | 'plan_first';
  modeHint?: ComposerModeHint;
  attachments: ChatAttachment[];
  selectedNodeId?: string;
}

export type ComposerSubmission = {
  retry?: OrdinaryRetry;
  transferToTask: (task: TaskSummary, sendWhileActive: boolean) =>
    { finish: (accepted: boolean, attempted: boolean, retry?: OrdinaryRetry) => void } | undefined;
};

interface RichComposerProps {
  projectId: string | null;
  // Undefined for new tasks; null while an existing task is loading.
  taskModel?: Pick<TaskSummary, 'id' | 'projectId' | 'model' | 'createdAt'> | null;
  taskProject?: Project | null;
  onProjectChange?: (projectId: string) => void;
  onAddProject?: (trigger: HTMLButtonElement | null) => void;
  showProjectSelector?: boolean;
  showModeSelector?: boolean;
  placeholder?: string;
  size?: 'hero' | 'compact';
  externalDraft?: { text: string; seq: number } | null;
  /** False declines a workspace command without consuming the typed slash input. */
  openingBusy?: boolean;
  onOpenCanvas?: () => void | boolean;
  onSpawnToolNode?: (toolKind: ToolNodeKind) => void | boolean;
  onSubmit: (payload: ComposerSubmitPayload, submission: ComposerSubmission) => Promise<boolean | OrdinarySendResult>;
}

export function RichComposer(props: RichComposerProps) {
  const [localDrafts] = useState(createComposerDrafts);
  const visit = useGraphStore(s => s.getTaskVisit());
  const owner = props.taskModel ? taskComposerOwner(props.taskModel) : props.taskModel === null ? 'loading:' + visit : 'welcome';
  return <OwnedRichComposer key={owner} {...props} owner={owner}
    drafts={props.taskModel ? taskComposerDrafts : localDrafts} />;
}

function OwnedRichComposer({
  projectId,
  taskModel,
  taskProject = null,
  onProjectChange,
  onAddProject,
  showProjectSelector = false,
  showModeSelector = true,
  placeholder,
  size = 'compact',
  externalDraft,
  openingBusy = false,
  onOpenCanvas,
  onSpawnToolNode,
  onSubmit, owner, drafts,
}: RichComposerProps & {owner: string; drafts: ComposerDrafts}) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);
  const { providers, options } = useModelCatalog();
  const enabledModels = useMemo(() => configuredComposerModels(options, providers), [options, providers]);
  const providerRead = useProviderStore(s => s.reads.providers);
  const loadingModels = !providerRead.confirmed && providerRead.phase !== 'error';
  const openSettings = useLayoutStore((s) => s.openSettings);

  const projects = useProjectStore((s) => s.projects);
  const settings = useSettingsStore((s) => s.settings);
  const loadingSettings = useSettingsStore((s) => s.loading);
  const loadingProjects = useProjectStore((s) => s.loading);
  const patchSettings = useSettingsStore((s) => s.patchSettings);
  const modeState = useSettingsStore(s => s.executionMode);
  const executionMode = 'value' in modeState ? modeState.value : undefined;

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const graph = useGraphStore((s) => s.graph);
  const selectedNodeId = useGraphStore((s) => s.selectedNodeId);
  const loadingTask = useGraphStore((s) => s.loadingTask);
  const visit = useGraphStore((s) => s.getTaskVisit());
  const generation = useChatGenerationControl();
  const sending = generation.busy;
  const stopFeedbackId = useId();
  const setFilePreview = useLayoutStore((s) => s.setFilePreview);

  const contextProjectId = taskModel ? taskModel.projectId : projectId;
  const activeProject: Project | undefined = projects.find(p => p.id === contextProjectId)
    ?? (taskProject?.id === contextProjectId ? taskProject : undefined);
  const [nodeReference, setNodeReference] = useComposerField(drafts, owner, 'nodeReference');
  useLayoutEffect(() => {
    if (drafts.reconcileProject(owner, contextProjectId)) {
      notify(isZh ? '项目已更改，已移除原项目的文件引用。' : 'Project changed; references to files in the former project were removed.',
        { kind: 'warning', announce: true });
    }
  }, [owner, drafts, contextProjectId, isZh, notify]);
  const nodeScope = { activeTaskId, graph, loadingTask, visit };
  const offered = size === 'compact' && taskModel?.id === activeTaskId
    ? captureChatNode(nodeScope, selectedNodeId) : null;
  const offeredNode = resolveChatNode(nodeScope, offered);
  const boundNode = resolveChatNode(nodeScope, nodeReference);
  // Deletion or task navigation retires a draft reference, including when store updates are batched.
  useLayoutEffect(() => {
    if (!nodeReference) return;
    const check = () => {
      const s = useGraphStore.getState();
      if (!resolveChatNode({ ...s, visit: s.getTaskVisit() }, nodeReference)) {
        setNodeReference(current => current === nodeReference ? null : current);
      }
    };
    check();
    return useGraphStore.subscribe(check);
  }, [nodeReference, setNodeReference]);

  const [value, setValue] = useComposerField(drafts, owner, 'value');
  const [pickedModel, setPickedModel] = useComposerField(drafts, owner, 'pickedModel');
  const [reasoningEffort, setReasoningEffort] = useComposerField(drafts, owner, 'reasoningEffort');
  const [modeHint, setModeHint] = useComposerField(drafts, owner, 'modeHint');
  const readPending = useCallback(() => drafts.get(owner).pending, [drafts, owner]);
  const draftPending = useSyncExternalStore(drafts.subscribe, readPending, readPending);
  const readRetry = useCallback(() => drafts.get(owner).retry, [drafts, owner]);
  const unresolvedRetry = useSyncExternalStore(drafts.subscribe, readRetry, readRetry);
  const readRetained = useCallback(() => drafts.get(owner).retained, [drafts, owner]);
  const retainedDrafts = useSyncExternalStore(drafts.subscribe, readRetained, readRetained);
  const [restoreIntent, setRestoreIntent] = useState<RetainedComposerDraft | null>(null);

  // Portal-positioned dropdowns (zero CSS transform conflict!)
  const projectMenuId = useId();
  const projectPickerLabel = isZh ? '选择项目' : 'Select project';
  const plusLabel = isZh ? '添加素材或工具' : 'Add items';
  const plusFilterLabel = isZh ? '直接输入筛选菜单项' : 'Type to filter items';
  const browseProjectFilesLabel = isZh ? '浏览项目文件…' : 'Browse project files…';
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [projectMenuPos, setProjectMenuPos] = useState<AnchorPos | null>(null);
  const modeMenuId = useId();
  const [modeMenu, setModeMenu] = useState<{ anchor: HTMLButtonElement; openingEvent: Event; initialFocus: MenuInitialFocus } | null>(null);
  const modeMenuOpen = modeMenu !== null;

  // Extensible scrollable `+` menu with direct type-to-search (no search box)
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [plusMenuPos, setPlusMenuPos] = useState<AnchorPos | null>(null);
  const [plusQuery, setPlusQuery] = useState('');
  const plusDialogId = useId();

  const [attachments, setAttachments] = useComposerField(drafts, owner, 'attachments');
  const attachmentCapacity = drafts.attachmentCapacity(owner);
  const attachmentPending = useSyncExternalStore(drafts.subscribe,
    () => attachmentCapacity.pending(), () => 0);
  const attachmentLimitMessage = isZh ? '每条消息最多可添加 6 个文件、4 张图片。未添加此次选择的素材。'
    : 'Each message supports up to 6 files and 4 images. No items from this selection were added.';
  const reportAttachmentLimit = useCallback(() => notify(attachmentLimitMessage, { kind: 'error', announce: true }), [attachmentLimitMessage, notify]);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const chooser = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => {
    chooser.current?.abort();
    chooser.current = null;
  }, [activeTaskId, activeProject?.id, taskModel?.id]);
  const [fileQuery, setFileQuery] = useState('');
  const searchProjectId = activeProject?.id;
  const fileSearchScope = filePickerOpen && searchProjectId ? JSON.stringify([owner, visit, searchProjectId]) : null;
  const readProjectFiles = useCallback(async (query: string) => {
    if (!searchProjectId) throw new Error('No project for file search');
    return readProjectFileSearch(await apiClient.searchProjectFiles(searchProjectId, query));
  }, [searchProjectId]);
  const fileSearch = useScopedSearch(fileSearchScope, fileQuery, readProjectFiles);
  const fileResults = fileSearch.items;
  const fileSearchBusy = fileSearch.phase === 'loading';

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const plusComposition = useEditorComposition();
  const browseConfirmation = useFixedEditorConfirmation<HTMLInputElement>(Boolean(filePickerOpen && activeProject));
  const pickerRef = useRef<HTMLDivElement>(null);
  const fileFilterRef = useRef<HTMLInputElement>(null);
  const fileBrowseRef = useRef<HTMLButtonElement>(null);
  const fileMatches = useComboboxResults(fileResults, filePickerOpen, path => path, JSON.stringify([fileSearchScope, fileQuery]));
  const filePopup = useAnchoredPopover({
    id: fileMatches.listId + '-popup', open: Boolean(filePickerOpen && activeProject), mounted: Boolean(filePickerOpen && activeProject),
    trigger: textareaRef, panel: pickerRef, focusOnOpen: true, onClose: () => setFilePickerOpen(false),
  });
  const plusBtnRef = useRef<HTMLButtonElement>(null);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const plusFilterInputRef = useRef<HTMLInputElement>(null);
  const plusClearRef = useRef<HTMLButtonElement>(null);
  const projectBtnRef = useRef<HTMLButtonElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);

  const lastStarterSeq = useRef<number | undefined>(undefined);
  const selectStarterEnd = useRef(false);
  const starterFocus = useRef<{
    element: HTMLTextAreaElement; from: Element | null; text: string; revision: number;
  } | null>(null);
  const [starterIntent, setStarterIntent] = useState<{
    text: string; revision: number; selection: [number, number, 'forward' | 'backward' | 'none'];
  } | null>(null);
  useLayoutEffect(() => {
    if (!externalDraft || externalDraft.seq === lastStarterSeq.current) return;
    lastStarterSeq.current = externalDraft.seq;
    const current = drafts.get(owner);
    const el = textareaRef.current;
    if (current.value.length > 0) {
      setStarterIntent({
        text: externalDraft.text, revision: current.revision.value,
        selection: [el?.selectionStart ?? current.value.length, el?.selectionEnd ?? current.value.length, el?.selectionDirection ?? 'none'],
      });
      return;
    }
    if (el && externalDraft.text !== current.value) {
      starterFocus.current = { element: el, from: el.ownerDocument.activeElement,
        text: externalDraft.text, revision: current.revision.value + 1 };
    }
    setValue(externalDraft.text);
  }, [externalDraft, drafts, owner, setValue]);
  useLayoutEffect(() => {
    const pending = starterFocus.current;
    if (pending) {
      const current = drafts.get(owner);
      // The external store may publish before the controlled input commits.
      // Finish at that precise commit; never schedule a later frame that
      // could reset a subsequent user's selection or steal their focus.
      if (current.revision.value !== pending.revision) starterFocus.current = null;
      else if (value === pending.text) {
        starterFocus.current = null;
        const { element: el, from } = pending;
        const active = el.ownerDocument.activeElement;
        if (el.isConnected && textareaRef.current === el && el.value === pending.text && !el.closest('[inert]') &&
            active === from) {
          el.focus({ preventScroll: true });
          el.setSelectionRange(el.value.length, el.value.length);
        }
      }
    }
    if (!selectStarterEnd.current) return;
    selectStarterEnd.current = false;
    const el = textareaRef.current;
    el?.setSelectionRange(el.value.length, el.value.length);
  }, [value, drafts, owner]);

  const modelProject = taskModel
    ? resolveTaskProject(taskModel.projectId, taskProject, projects.find((p) => p.id === taskModel.projectId))
    : activeProject;
  const missingProject = Boolean(taskModel?.projectId && !modelProject);
  const modelScope = taskModel ? `task:${taskModel.id}` : `project:${activeProject?.id ?? ''}`;
  const loadingModelContext = loadingModels || taskModel === null || loadingProjects || loadingSettings;
  const activeModelMeta = taskModel === null ? undefined : resolveComposerModel(enabledModels, {
    selected: pickedModel?.scope === modelScope ? pickedModel.value : undefined,
    task: taskModel?.model,
    defaults: missingProject ? []
      : [modelProject?.defaultModel, settings?.roleModels.assistant, settings?.roleModels.defaultModel],
    defaultsReady: !loadingModelContext && !missingProject && settings !== null,
  }, providers);
  const effortLevels = useMemo(() => {
    if (!activeModelMeta?.reasoning) return [];
    return activeModelMeta.supportedEfforts.length > 0
      ? activeModelMeta.supportedEfforts
      : ['low', 'medium', 'high'];
  }, [activeModelMeta]);

  useEffect(() => {
    if (loadingModelContext || !activeModelMeta) return;
    if (effortLevels.length === 0) {
      if (reasoningEffort) setReasoningEffort('');
      return;
    }
    if (!reasoningEffort || !effortLevels.includes(reasoningEffort)) {
      const preferred =
        activeModelMeta?.defaultEffort && effortLevels.includes(activeModelMeta.defaultEffort)
          ? activeModelMeta.defaultEffort
          : effortLevels[Math.floor(effortLevels.length / 2)]!;
      setReasoningEffort(preferred);
    }
  }, [activeModelMeta, effortLevels, reasoningEffort, loadingModelContext, setReasoningEffort]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const minH = size === 'hero' ? 60 : 38;
    const maxH = size === 'hero' ? 220 : 160;
    el.style.height = `${Math.min(maxH, Math.max(minH, el.scrollHeight))}px`;
  }, [value, size]);

  const updateProjectPosition = useCallback(() => {
    const width = Math.min(256, Math.max(0, window.innerWidth - 20));
    setProjectMenuPos(computePopoverAnchor(projectBtnRef.current, width, 238, 'left'));
  }, []);
  const projectPopup = useAnchoredPopover({
    id: projectMenuId, open: showProjectSelector && projectMenuOpen,
    mounted: Boolean(showProjectSelector && projectMenuOpen && projectMenuPos),
    trigger: projectBtnRef, panel: projectMenuRef, position: updateProjectPosition, focusOnOpen: true,
    onClose: () => setProjectMenuOpen(false),
  });

  const readLocalAttachment = useCallback(async (file: File): Promise<DraftAttachment> => {
    const mime = file.type || 'application/octet-stream';
    const isImage = mime.startsWith('image/');
    if (isImage) {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Read failed'));
        reader.readAsDataURL(file);
      });

      let assetUrl = dataUrl;
      const workspace = useGraphStore.getState();
      const taskList = useTaskStore.getState();
      const listed = taskList.tasks.find(task => task.id === taskModel?.id) ??
        taskList.archivedTasks.find(task => task.id === taskModel?.id);
      const live = workspace.activeTaskId === taskModel?.id ? workspace.activeTask : undefined;
      const matchesIncarnation = taskModel && (
        (live?.createdAt === taskModel.createdAt && (!listed || listed.createdAt === taskModel.createdAt)) ||
        (workspace.activeTaskId !== taskModel.id && listed?.createdAt === taskModel.createdAt));
      // A file already granted by the browser remains in its own draft; if
      // the ID was superseded, keep its local bytes rather than upload them
      // into the replacement record's assets endpoint.
      if (taskModel?.id && matchesIncarnation && !isChatTaskInstanceConflicted(taskModel)) {
        const res = await apiClient.uploadTaskAsset(taskModel.id, {
          dataUrl,
          fileName: file.name,
          mimeType: mime,
        });
        assetUrl = res.asset.assetUrl;
      }

      return {
          kind: 'image',
          label: file.name || 'pasted-image.png',
          value: assetUrl,
          assetUrl,
          mimeType: mime,
        };
    }

    let inlineContent: string | undefined;
    if (
      (mime.startsWith('text/') ||
        mime.includes('json') ||
        mime.includes('xml') ||
        TEXT_LIKE_EXT.test(file.name)) &&
      file.size <= 128 * 1024
    ) {
      const text = await file.text();
      inlineContent = text.slice(0, 16000);
    }

    return {
      kind: 'file',
      label: file.name || 'attachment',
      value: file.name || 'attachment',
      mimeType: mime,
      content: inlineContent,
    };
  }, [taskModel?.id, taskModel?.createdAt]);

  const attachLocalFiles = useCallback(async (files: File[]) => {
    if (!files.length) return;
    if (files.some(file => file.size > 25 * 1024 * 1024)) {
      notify(isZh ? '文件超过 25 MiB，未添加此次选择的素材。' : 'File exceeds 25 MiB. No items were added.', { kind: 'error' });
      return;
    }
    const reservation = attachmentCapacity.reserve(files.map(file => file.type.startsWith('image/') ? 'image' : 'file'));
    if (!reservation) { reportAttachmentLimit(); return; }
    try {
      // Wait for every granted read/upload, including failed ones, before releasing the
      // reservation. Never attach a partial selection or reorder it by completion time.
      const settled = await Promise.allSettled(files.map(readLocalAttachment));
      if (settled.every(item => item.status === 'fulfilled')) reservation.finish(settled.map(item => item.value));
      else notify(isZh ? '附件读取失败，未添加此次选择的素材。' : 'Failed to attach files. No items were added.', { kind: 'error', announce: true });
    } finally { reservation.finish(); }
  }, [attachmentCapacity, isZh, notify, readLocalAttachment, reportAttachmentLimit]);

  const runFileChoice = useCallback(async (consume: (signal: AbortSignal) => Promise<void>) => {
    if (chooser.current) return;
    const request = new AbortController();
    chooser.current = request;
    try {
      await consume(request.signal);
    } catch {
      if (!request.signal.aborted) notify(isZh ? '无法选择文件' : 'Could not choose a file', { kind: 'error' });
    } finally {
      if (chooser.current === request) chooser.current = null;
    }
  }, [isZh, notify]);

  const chooseLocalAttachments = useCallback((imagesOnly: boolean) => runFileChoice(async signal => {
    const result = await chooseComposerAttachments(imagesOnly, plusBtnRef.current ?? textareaRef.current, signal, attachmentCapacity.remaining());
    if (signal.aborted || result.status === 'cancelled') return;
    if (result.status === 'error') {
      if (result.reason === 'too-many') { reportAttachmentLimit(); return; }
      notify(result.reason === 'too-large' ? (isZh ? '文件超过 25 MiB' : 'File exceeds 25 MiB')
        : (isZh ? '无法选择文件' : 'Could not choose a file'), { kind: 'error' });
      return;
    }
    // Once the browser grants a File, its pending read belongs to this draft
    // even if the same task's drawer is moved/hidden before it completes.
    await attachLocalFiles(result.files);
  }), [attachLocalFiles, attachmentCapacity, isZh, notify, runFileChoice, reportAttachmentLimit]);

  // Extensible scrollable `+` menu items (currently: Add Image & Add File; more tools plug in seamlessly)
  const availableAttachments = attachmentCapacity.remaining();
  const filesRemaining = availableAttachments.file;
  const imagesRemaining = availableAttachments.image;
  const plusItems = useMemo<PlusMenuItem[]>(
    () => [
      {
        id: 'add_image',
        labelZh: '添加图片',
        labelEn: 'Add image',
        descZh: `附带截图或参考图（剩余 ${imagesRemaining} 张）`,
        descEn: `Attach screenshots or images (${imagesRemaining} remaining)`,
        keywords: ['图片', '照片', '截图', '图像', 'image', 'photo', 'pic', 'img', 'tp'],
        icon: ImagePlus,
        onTrigger: () => { void chooseLocalAttachments(true); },
      },
      {
        id: 'add_file',
        labelZh: '添加文件',
        labelEn: 'Add file',
        descZh: `上传本地文档或代码文件（剩余 ${filesRemaining} 个文件）`,
        descEn: `Attach local documents or code (${filesRemaining} files remaining)`,
        keywords: ['文件', '附件', '文档', '代码', 'file', 'doc', 'attach', 'upload', 'wj'],
        icon: FilePlus2,
        onTrigger: () => { void chooseLocalAttachments(false); },
      },
    ],
    [chooseLocalAttachments, filesRemaining, imagesRemaining],
  );

  const filteredPlusItems = useMemo(() => {
    const q = plusQuery.trim().toLowerCase();
    if (!q) return plusItems;
    return plusItems.filter(
      (item) =>
        item.labelZh.toLowerCase().includes(q) ||
        item.labelEn.toLowerCase().includes(q) ||
        (item.descZh && item.descZh.toLowerCase().includes(q)) ||
        (item.descEn && item.descEn.toLowerCase().includes(q)) ||
        item.keywords.some((k) => k.toLowerCase().includes(q)),
    );
  }, [plusItems, plusQuery]);

  const plusMatches = useComboboxResults(filteredPlusItems, plusMenuOpen, item => item.id);
  const updatePlusPosition = useCallback(() => {
    setPlusMenuPos(computePopoverAnchor(plusBtnRef.current, Math.min(224, Math.max(0, window.innerWidth - 20)), 160, 'left'));
  }, []);
  const clearPlusFilter = () => {
    plusFilterInputRef.current?.focus({ preventScroll: true });
    setPlusQuery('');
    plusMatches.reset();
  };
  const plusPopup = useAnchoredPopover({
    id: plusDialogId, open: plusMenuOpen, mounted: Boolean(plusMenuOpen && plusMenuPos),
    trigger: plusBtnRef, panel: plusMenuRef, position: updatePlusPosition, focusOnOpen: true,
    onEscape: () => {
      if (!plusQuery) return false;
      clearPlusFilter();
      return true;
    },
    onClose: () => {
      setPlusMenuOpen(false);
      setPlusQuery('');
    },
  });
  const choosePlusItem = (item: PlusMenuItem | undefined) => {
    if (item && !chooser.current && plusPopup.ownsFocus() && plusPopup.close(true)) item.onTrigger();
  };
  const handlePlusFilterKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!plusPopup.ownsKey(event.nativeEvent) || event.shiftKey || plusComposition.isProtected(event)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (plusMatches.move(event.key === 'ArrowDown' ? 1 : -1)) event.preventDefault();
      return;
    }
    const enter = plusComposition.plainEnterDecision(event);
    if (enter === 'pass') return;
    event.preventDefault();
    if (enter === 'activate') choosePlusItem(plusMatches.active);
  };

  const setExecutionMode = (next: 'autopilot' | 'plan_first') => {
    void patchSettings({ canvas: { executionMode: next } });
  };

  const openModeMenu = (anchor: HTMLButtonElement, openingEvent: Event, initialFocus: MenuInitialFocus) => {
    setProjectMenuOpen(false);
    setPlusMenuOpen(false);
    setFilePickerOpen(false);
    setModeMenu({ anchor, openingEvent, initialFocus });
  };

  const activeModeOption =
    EXECUTION_MODES.find((m) => m.id === executionMode) ?? EXECUTION_MODES[0]!;
  const ActiveModeIcon = executionMode ? activeModeOption.icon : Compass;
  const modeLabel = executionMode ? (isZh ? activeModeOption.labelZh : activeModeOption.labelEn)
    : (isZh ? '执行模式未确认' : 'Execution mode unconfirmed');

  const slashMatches = useMemo(() => {
    if (!value.startsWith('/') || value.includes(' ') || value.includes('\n')) return [];
    const q = value.toLowerCase();
    return SLASH_COMMANDS.filter(
      (c) =>
        c.cmd.startsWith(q) ||
        c.labelZh.toLowerCase().includes(q.slice(1)) ||
        c.labelEn.toLowerCase().includes(q.slice(1)),
    );
  }, [value]);

  const editorReadOnly = taskModel === null || loadingTask || ((sending || draftPending) && Boolean(nodeReference));
  const slashOpen = slashMatches.length > 0 && !editorReadOnly &&
    !filePickerOpen && !plusMenuOpen && !projectMenuOpen && !modeMenuOpen;
  const slashResults = useComboboxResults(slashMatches, slashOpen, item => item.id, value);
  const slashListLabel = isZh ? '快捷指令' : 'Slash commands';

  const applySlashCommand = (item: SlashCommandItem) => {
    if (item.action) {
      if (openingBusy) return;
      const accepted = item.action === 'open_canvas' ? onOpenCanvas?.()
        : onSpawnToolNode?.(item.action === 'tool_terminal' ? 'terminal' : item.action === 'tool_browser' ? 'browser' : 'database');
      if (accepted !== false) setValue('');
      return;
    }
    // Pointer selection belongs to this editor too. Keep its real focus
    // without a delayed focus() that could steal ownership from another popup.
    textareaRef.current?.focus({ preventScroll: true });
    setValue('');
    if (item.executionMode) {
      setExecutionMode(item.executionMode);
      return;
    }
    if (item.modeHint) {
      setModeHint(item.modeHint);
      return;
    }

  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const files = items.filter(item => item.kind === 'file').map(item => item.getAsFile()).filter((file): file is File => file !== null);
    if (files.length) {
      e.preventDefault();
      void attachLocalFiles(files);
    }
  };

  const handleAddRepoFile = (relPath: string) => {
    if (!contextProjectId) return;
    if (!drafts.get(owner).attachments.some(a => a.kind === 'file' && a.value === relPath && a.draftProjectId === contextProjectId)) {
      const reservation = attachmentCapacity.reserve(['file']);
      if (reservation) reservation.finish([{ kind: 'file', label: relPath, value: relPath, draftProjectId: contextProjectId }]);
      else reportAttachmentLimit();
    }
    setFileQuery('');
  };

  const playbackOnly = attachments.length === 0 && isTaskPlayback(value, taskModel?.id, graph);
  const instanceBlocked = useChatTaskInstanceConflict(taskModel);
  const canSend = Boolean(contextProjectId) && !editorReadOnly && !openingBusy && !instanceBlocked && modeState.phase === 'ready' && taskModel !== null && !loadingTask && !sending && !draftPending && !attachmentPending && !attachmentLimitViolation(attachments) &&
    (playbackOnly || (Boolean(activeModelMeta) && Boolean(value.trim() || attachments.length)));
  const handleSend = async () => {
    const currentMode = useSettingsStore.getState().executionMode;
    if (!canSend || currentMode.phase !== 'ready' || currentMode.value !== executionMode) return;
    const state = useGraphStore.getState();
    if (chatGenerationBusy() || state.loadingTask || isChatTaskInstanceConflicted(taskModel)) return;
    if (taskModel && (state.activeTaskId !== taskModel.id || state.activeTask?.createdAt !== taskModel.createdAt ||
        state.activeTask.projectId !== contextProjectId || state.getTaskVisit() !== visit)) return;
    const current = drafts.get(owner);
    const explicitNode = resolveChatNode({ ...state, visit: state.getTaskVisit() }, current.nodeReference);
    if (current.nodeReference && !explicitNode) {
      setNodeReference(null);
      return;
    }
    if (drafts.reconcileProject(owner, contextProjectId)) return;
    if (attachmentCapacity.pending() || attachmentLimitViolation(drafts.get(owner).attachments)) return;
    const submitted = drafts.begin(owner);
    if (!submitted) return;
    let accepted = false;
    let retry: OrdinaryRetry | undefined;
    try {
      const payload: ComposerSubmitPayload = {
        content: submitted.value.trim() || (isZh ? '请结合我附带的素材进行分析。' : 'Analyze the attached items.'),
        model: activeModelMeta?.value ?? '',
        reasoningEffort: submitted.reasoningEffort || undefined,
        executionMode: currentMode.value,
        modeHint: submitted.modeHint ?? undefined,
        attachments: payloadAttachments(submitted.attachments),
        ...(explicitNode && { selectedNodeId: explicitNode.id }),
      };
      const result = await onSubmit(payload, {
        retry: submitted.retry,
        transferToTask: (task, sendWhileActive) => {
          if (taskModel !== undefined) return undefined;
          const targetOwner = taskComposerOwner(task);
          const source = sendWhileActive ? drafts.get(owner) : submitted;
          if (!taskComposerDrafts.adopt(targetOwner, source, task.id, sendWhileActive)) return undefined;
          if (sendWhileActive) drafts.forwardAttachments(owner, update => taskComposerDrafts.set(targetOwner, 'attachments', update), taskComposerDrafts.attachmentCapacity(targetOwner));
          const original = draftForTask(submitted, task.id);
          return { finish: (ok, attempted, retry) => {
            if (sendWhileActive) taskComposerDrafts.finish(targetOwner, original, ok, attempted ? 'unconfirmed' : 'retained', retry);
          }};
        },
      });
      accepted = typeof result === 'boolean' ? result : result.accepted;
      retry = typeof result === 'boolean' ? undefined : result.retry;
    } catch {
      // The submitting view reports its own failure. The exact draft remains.
    } finally {
      drafts.finish(owner, submitted, accepted, taskModel ? 'unconfirmed' : undefined, retry);
    }
  };

  const ownsSendLayer = () => !hasOpenDialogs() && !hasOpenPopovers();
  const sendConfirmation = useFixedEditorConfirmation<HTMLTextAreaElement>(
    canSend && !slashOpen && !filePickerOpen && !plusMenuOpen && !projectMenuOpen && !modeMenuOpen,
    'plain', ownsSendLayer);
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Candidate selection belongs to the native input even when the current
    // preedit resembles a slash command or project-file action.
    if (e.defaultPrevented || sendConfirmation.composition.isProtected(e)) return;
    if (slashOpen) {
      // Native multiline selection/editing, including modified arrows and
      // Shift+Enter, remains the textarea's job, not a suggested action.
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (slashResults.move(e.key === 'ArrowDown' ? 1 : -1)) e.preventDefault();
        return;
      }
      const enter = sendConfirmation.composition.plainEnterDecision(e);
      if (enter !== 'pass' || e.key === 'Tab') {
        e.preventDefault();
        if ((enter === 'activate' || (e.key === 'Tab' && !e.repeat)) && slashResults.active) {
          applySlashCommand(slashResults.active);
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setValue('');
        return;
      }
    }

    // The shared plain-Enter action already handled every admissible send.
    // When blocked, keep bare Enter from accidentally editing the retained draft.
    if (sendConfirmation.composition.plainEnterDecision(e) !== 'pass') {
      e.preventDefault();
    } else if (e.key === '@' && activeProject && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) {
      // Only trigger repo file mention picker at start of input or after whitespace
      // so users can freely type emails (a@b.com), scoped packages, or decorators.
      const currentVal = e.currentTarget.value;
      const cursor = e.currentTarget.selectionStart ?? currentVal.length;
      const prevChar = cursor > 0 ? currentVal[cursor - 1] : '';
      if (!prevChar || /\s/.test(prevChar)) {
        e.preventDefault();
        setPlusMenuOpen(false);
        setProjectMenuOpen(false);
        setModeMenu(null);
        setFilePickerOpen(true);
        setFileQuery('');
      }
    }
  };

  const openProjectFileBrowser = (suggestedRelativePath?: string) => {
    if (suggestedRelativePath !== undefined && (fileSearch.phase !== 'ready' || !fileResults.includes(suggestedRelativePath))) return;
    if (!activeProject || chooser.current || !filePopup.ownsFocus() || !filePopup.close(true)) return;
    const id = activeProject.id;
    void runFileChoice(async signal => {
      const result = await chooseComposerProjectFile(id, textareaRef.current, signal, suggestedRelativePath);
      if (signal.aborted) return;
      if (result.status === 'selected') handleAddRepoFile(result.relativePath);
      else if (result.status === 'error' && !result.reported) notify(isZh ? '无法选择项目文件' : 'Could not choose a project file', { kind: 'error' });
    });
  };

  const handlePickerKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!filePopup.ownsKey(event.nativeEvent) || event.shiftKey) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (fileMatches.move(event.key === 'ArrowDown' ? 1 : -1)) event.preventDefault();
      return;
    }
    const enter = plainEditorEnterDecision(event.nativeEvent);
    if (enter === 'pass') return;
    event.preventDefault();
    if (enter === 'activate' && fileSearch.phase === 'ready' && fileMatches.active !== undefined) {
      openProjectFileBrowser(fileMatches.active);
    }
  };

  const showTopShelf = showProjectSelector || showModeSelector;
  const activeHintMeta = modeHint ? HINT_META[modeHint] : null;
  const ActiveHintIcon = activeHintMeta?.icon;

  return (
    <div className="relative w-full">
      {/* Inline `/` Slash Command Menu (anchored cleanly above the entire composer) */}
      {slashOpen && (
        <div className="orkeva-pop-in absolute right-0 bottom-full left-0 z-40 mb-2 max-h-[280px] overflow-y-auto rounded-[18px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 shadow-[var(--shadow-dropdown)]">
          <div className="px-2.5 py-1 text-ui-10-5px font-medium text-[var(--text-muted)]">
            {slashListLabel}
          </div>
          <div ref={slashResults.listRef} id={slashResults.listId} role="listbox" aria-label={slashListLabel}>
          {slashMatches.map(item => {
            const Icon = item.icon;
            const active = slashResults.active === item;
            const name = item.cmd + ' ' + (isZh ? item.labelZh : item.labelEn);
            return (
              <ActionButton
                key={item.id}
                id={slashResults.optionId(item)}
                role="option"
                tabIndex={-1}
                aria-selected={active}
                label={name}
                aria-label={name}
                description={isZh ? item.descZh : item.descEn}
                icon={<Icon className="h-3.5 w-3.5 text-[var(--accent)]" />}
                variant="plain"
                tooltip={false}
                type="button"
                aria-disabled={item.action && openingBusy ? true : undefined}
                onPointerMove={event => { if (event.pointerType !== 'touch') slashResults.highlight(item); }}
                onMouseDown={event => { if (event.button === 0) event.preventDefault(); }}
                onClick={() => applySlashCommand(item)}
                className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                  active ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
                } aria-disabled:cursor-default aria-disabled:opacity-50`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-ui-12px font-medium text-[var(--text-primary)]">
                      {item.cmd}
                    </span>
                    <span className="text-ui-12px text-[var(--text-secondary)]">
                      {isZh ? item.labelZh : item.labelEn}
                    </span>
                  </div>
                  <div className="truncate text-ui-11px text-[var(--text-muted)]">
                    {isZh ? item.descZh : item.descEn}
                  </div>
                </div>
              </ActionButton>
            );
          })}
          </div>
        </div>
      )}

      {/* Inline `@` repository lookup; its real file chooser is a separate action. */}
      {filePickerOpen && activeProject && (
        <div
          ref={pickerRef}
          onKeyDown={event => {
            stopPopupEvent(event);
            if (event.key === 'Tab' && filePopup.ownsKey(event.nativeEvent) &&
              (event.shiftKey ? event.target === fileFilterRef.current : event.target === fileBrowseRef.current)) filePopup.close(true);
          }}
          onKeyUp={stopPopupEvent}
          onMouseDown={stopPopupEvent}
          onClick={stopPopupEvent}
          className="orkeva-pop-in absolute right-0 bottom-full left-0 z-40 mb-2 overflow-hidden rounded-[18px] border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-dropdown)]"
        >
          <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2">
            <AtSign aria-hidden="true" className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <input
              ref={fileFilterRef}
              data-popup-initial-focus=""
              type="text"
              role="combobox"
              aria-label={t('composer.searchFiles')}
              aria-expanded={true}
              aria-autocomplete="list"
              aria-controls={fileMatches.listId}
              aria-activedescendant={fileMatches.activeOptionId}
              value={fileQuery}
              onChange={(event) => {
                const next = event.target.value;
                if (next === fileQuery) return;
                fileMatches.reset();
                setFileQuery(next);
              }}
              {...browseConfirmation.bind(() => openProjectFileBrowser(), handlePickerKeyDown)}
              placeholder={t('composer.searchFiles')}
              className="w-full bg-transparent text-ui-12-5px text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none"
            />
            <IconButton size="xs" label={isZh ? '关闭文件搜索' : 'Close file search'}
              icon={<X className="h-3.5 w-3.5" />} onClick={() => filePopup.close(true)} />
          </div>
          <span id={fileMatches.listId + '-context'} className="sr-only">
            {isZh ? `项目 ${activeProject.name} 中的相对路径` : `Relative path in project ${activeProject.name}`}
          </span>
          <div className="max-h-52 overflow-y-auto p-1.5">
            <div ref={fileMatches.listRef} id={fileMatches.listId} role="listbox" aria-label={isZh ? '项目文件' : 'Project files'}
              aria-busy={fileSearchBusy || undefined}>
              {fileResults.map(path => (
                <button
                  key={path}
                  id={fileMatches.optionId(path)}
                  type="button"
                  role="option"
                  aria-selected={fileMatches.active === path}
                  aria-label={path}
                  aria-describedby={fileMatches.listId + '-context'}
                  tabIndex={-1}
                  onPointerMove={(event) => { if (event.pointerType !== 'touch' && filePopup.ownsFocus()) fileMatches.highlight(path); }}
                  onMouseDown={(event) => { if (event.button === 0) event.preventDefault(); }}
                  onClick={() => openProjectFileBrowser(path)}
                  className={`flex w-full cursor-pointer items-center rounded-lg px-2.5 py-1.5 text-left font-mono text-ui-11-5px transition ${
                    fileMatches.active === path
                      ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span className="truncate">{path}</span>
                </button>
              ))}
            </div>
            {fileSearch.phase === 'error' ? (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <p role="alert" className="text-ui-11-5px text-rose-600 dark:text-rose-400">{t('composer.fileSearchFailed')}</p>
                <ActionButton label={t('composer.retryFileSearch')} variant="secondary" size="xs" touchTarget="comfortable"
                  onMouseDown={event => { if (event.button === 0) event.preventDefault(); }}
                  onClick={() => {
                    if (!filePopup.ownsFocus()) return;
                    fileFilterRef.current?.focus({ preventScroll: true });
                    fileSearch.retry();
                  }} />
              </div>
            ) : (fileSearchBusy || (fileSearch.phase === 'ready' && !fileResults.length)) && (
              <div role="status" className="px-3 py-4 text-center text-ui-11-5px text-[var(--text-muted)]">
                {fileSearchBusy ? (isZh ? '正在搜索…' : 'Searching files…') : t('composer.noFilesFound')}
              </div>
            )}
          </div>
          <div className="border-t border-[var(--border-subtle)] p-1.5">
            <ActionButton ref={fileBrowseRef} variant="plain" label={browseProjectFilesLabel} fixedShortcut={browseConfirmation.shortcut} hintPlacement="row-end"
              onClick={() => openProjectFileBrowser()}
              className="relative flex h-7 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-12px text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--accent)]">
              <FolderOpen size={14} aria-hidden />
              {browseProjectFilesLabel}
            </ActionButton>
          </div>
        </div>
      )}

      {/* Integrated Two-Tier Sculpted Composer Frame */}
      <div
        style={{ boxShadow: 'var(--shadow-composer)', maxHeight: 'var(--composer-frame-max-height, none)' }}
        className="overflow-x-hidden overflow-y-auto rounded-[22px] border border-[var(--border-default)] bg-[var(--bg-surface)] transition-colors duration-150 focus-within:border-[var(--border-strong)]"
      >
        {/* Top Recessed Context Shelf: Project Selector & Execution Mode */}
        {showTopShelf && (
          <div className="flex items-center justify-between gap-2 px-3 py-1.5">
            <div className="flex min-w-0 items-center gap-1">
              {showProjectSelector && (
                <ActionButton
                  ref={projectBtnRef}
                  type="button"
                  variant="plain"
                  label={projectPickerLabel}
                  description={activeProject?.name}
                  tooltip={false}
                  data-composer-project-trigger
                  aria-label={projectPickerLabel}
                  aria-haspopup="dialog"
                  aria-expanded={projectMenuOpen}
                  aria-controls={projectMenuOpen ? projectMenuId : undefined}
                  onClick={event => {
                    if (projectMenuOpen) {
                      projectPopup.close(true);
                      return;
                    }
                    setModeMenu(null);
                    setPlusMenuOpen(false);
                    setFilePickerOpen(false);
                    event.currentTarget.focus({ preventScroll: true });
                    const projectState = useProjectStore.getState();
                    if (projectState.loadStatus === 'error' || projectState.loadStatus === 'idle') void projectState.loadProjects();
                    setProjectMenuOpen(true);
                  }}
                  className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-ui-12px transition ${
                    projectMenuOpen
                      ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                      : activeProject
                        ? 'font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Folder aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" strokeWidth={1.85} />
                  <span className="max-w-[160px] truncate">
                    {activeProject?.name ?? `${projectPickerLabel}…`}
                  </span>
                  <ChevronDown aria-hidden="true"
                    className={`h-3 w-3 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
                      projectMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </ActionButton>
              )}

              {showProjectSelector && showModeSelector && (
                <span className="mx-0.5 h-3.5 w-px bg-[var(--border-default)]" aria-hidden />
              )}

              {showModeSelector && (
                <ActionButton
                  type="button"
                  variant="plain"
                  label={modeLabel}
                  aria-busy={modeState.phase === 'loading' || modeState.phase === 'saving' || undefined}
                  tooltip={false}
                  touchTarget="comfortable"
                  description={isZh ? '执行模式' : 'Execution mode'}
                  aria-haspopup="menu"
                  aria-expanded={modeMenuOpen}
                  aria-controls={modeMenuOpen ? modeMenuId : undefined}
                  onClick={(event) => {
                    if (modeMenuOpen) setModeMenu(null);
                    else openModeMenu(event.currentTarget, event.nativeEvent, 'checked');
                  }}
                  onKeyDown={(event) => {
                    if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
                        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.getModifierState('AltGraph') ||
                        (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
                    event.preventDefault();
                    event.stopPropagation();
                    openModeMenu(event.currentTarget, event.nativeEvent, event.key === 'ArrowDown' ? 'first' : 'last');
                  }}
                  className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-ui-12px transition focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
                    modeMenuOpen
                      ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                      : executionMode === 'plan_first'
                        ? 'font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <ActiveModeIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} />
                  <span>{modeLabel}</span>
                  <ChevronDown aria-hidden="true"
                    className={`h-3 w-3 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
                      modeMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </ActionButton>
              )}
            </div>

            {/* Quiet Git Branch Indicator on Welcome Hero */}
            {showProjectSelector && activeProject?.gitStatus?.branch && (
              <div className="hidden items-center gap-1.5 pr-1 font-mono text-ui-11px text-[var(--text-muted)] sm:flex">
                <GitBranch className="h-3 w-3" />
                <span className="max-w-[120px] truncate">{activeProject.gitStatus.branch}</span>
                {activeProject.gitStatus.dirtyCount > 0 && (
                  <span className="tabular-nums flex items-center gap-1 text-amber-500">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                    {activeProject.gitStatus.dirtyCount}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Inner Crisp Input Sheet */}
        <div
          className={`bg-[var(--bg-composer)] ${
            showTopShelf ? 'rounded-t-[18px] border-t border-[var(--border-subtle)]' : ''
          } ${size === 'hero' ? 'px-4 pt-3.5 pb-3' : 'px-3.5 pt-3 pb-2.5'}`}
        >
          {!!attachmentPending && <p role="status" className="px-2 py-1 text-xs text-[var(--text-muted)]">{isZh ? '正在准备附件…' : 'Preparing attachments…'}</p>}
          {/* A canvas selection offers a reference; only an explicit choice attaches it to this message. */}
          {(attachments.length > 0 || activeHintMeta || offeredNode || boundNode) && (
            <div className="mb-2.5 flex flex-wrap items-center gap-1.5 overflow-x-hidden overflow-y-auto overscroll-contain"
              style={{ maxHeight: 'var(--composer-attachments-max-height, none)' }}>
              {boundNode ? (
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-default)] px-2 py-0.5 text-ui-11px">
                  <Layers className="h-3 w-3 text-[var(--accent)]" />
                  <span>{isZh ? '本条消息引用：' : 'This message references:'}</span>
                  <span className="max-w-[180px] truncate" title={boundNode.id}>{boundNode.title} ({boundNode.id})</span>
                  <IconButton size="xs" className="!size-4" disabled={sending}
                    label={isZh ? '移除节点引用' : 'Remove node reference'} icon={<X className="h-3 w-3" />}
                    onClick={() => setNodeReference(null)} />
                </span>
              ) : offeredNode && (
                <ActionButton label={(isZh ? '引用到本条消息：' : 'Reference in this message: ') + offeredNode.title + ' (' + offeredNode.id + ')'} variant="plain" icon={<Layers className="h-3 w-3" />} type="button" disabled={sending}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-default)] px-2 py-0.5 text-ui-11px text-[var(--text-secondary)]"
                  onClick={() => setNodeReference(offered)}>

                  <span>{isZh ? '引用到本条消息：' : 'Reference in this message:'}</span>
                  <span className="max-w-[180px] truncate" title={offeredNode.id}>{offeredNode.title} ({offeredNode.id})</span>
                </ActionButton>
              )}

              {activeHintMeta && ActiveHintIcon && (
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-2 py-0.5 text-ui-11px font-medium text-[var(--accent)]">
                  <ActiveHintIcon className="h-3 w-3" />
                  <span>{isZh ? activeHintMeta.zh : activeHintMeta.en}</span>
                  <IconButton size="xs" touchTarget="comfortable" className="!size-4 !rounded-full" label={isZh ? '移除模式提示' : 'Remove mode hint'}
                    icon={<X className="h-2.5 w-2.5" />} onClick={() => setModeHint(null)} />
                </span>
              )}

              {attachments.map((att, idx) =>
                att.kind === 'image' && att.assetUrl ? (
                  <ContextActionGroup
                    key={`${att.value}-${idx}`}
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-input)] pr-0.5"
                  >
                    <AssetImage src={att.assetUrl} alt={att.label} className="size-11 rounded-[11px] object-cover" />
                    <IconButton size="xs" visibility="contextual" label={isZh ? `移除附件：${att.label}` : `Remove attachment: ${att.label}`}
                      icon={<X className="size-3.5" />}
                      onClick={() => setAttachments((p) => p.filter((_, i) => i !== idx))} />
                  </ContextActionGroup>
                ) : (
                  <DraftAttachmentChip key={`${att.value}-${idx}`}
                    attachment={att} projectId={activeProject?.id}
                    removeLabel={isZh ? `移除附件：${att.label}` : `Remove attachment: ${att.label}`}
                    onPreview={setFilePreview}
                    onRemove={() => setAttachments((p) => p.filter((_, i) => i !== idx))} />
                ),
              )}
            </div>
          )}

          {/* Prompt Textarea */}
          <textarea
            ref={textareaRef}
            value={value}
            readOnly={editorReadOnly}
            aria-autocomplete={slashOpen ? 'list' : undefined}
            aria-controls={slashOpen ? slashResults.listId : undefined}
            aria-activedescendant={slashResults.activeOptionId}
            onChange={(e) => setValue(e.target.value)}
            {...sendConfirmation.bind(() => void handleSend(), handleKeyDown)}
            onPaste={handlePaste}
            onDragOver={event => { if (Array.from(event.dataTransfer.types).includes('Files')) event.preventDefault(); }}
            onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void attachLocalFiles(Array.from(event.dataTransfer.files)); } }}
            placeholder={placeholder ?? t('composer.placeholderActive')}
            rows={size === 'hero' ? 2 : 1}
            style={{ maxHeight: 'var(--composer-textarea-max-height, none)' }}
            className={`w-full resize-none bg-transparent text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none ${
              size === 'hero'
                ? 'px-0.5 text-ui-14-5px leading-[1.6]'
                : 'px-0.5 text-ui-13-5px leading-[1.55]'
            }`}
          />

          <ExecutionModeFeedback />
          <ChatStopFeedback control={generation} id={stopFeedbackId} />
          {unresolvedRetry && !draftPending && (
            <p role="status" className="text-ui-11px text-[var(--text-muted)]">
              {isZh ? '上次发送未获确认。重试会检查同一次提交；编辑草稿可新建独立消息。'
                : 'Send unconfirmed. Retrying checks the same submission; editing starts a new message.'}
            </p>
          )}
          {retainedDrafts.map((retained, index) => {
            const label = retained.kind === 'unconfirmed'
              ? (isZh ? '恢复未确认草稿' : 'Restore unconfirmed draft')
              : (isZh ? '恢复保留草稿' : 'Restore retained draft');
            const named = retainedDrafts.length > 1 ? label + ' (' + (index + 1) + ')' : label;
            return <div key={retained.id} className="flex min-w-0 flex-wrap items-center gap-1 text-ui-11px">
              <span className="min-w-0 flex-1 truncate text-[var(--text-muted)]">
                {retained.kind === 'unconfirmed' ? (isZh ? '早先消息未获确认，请先检查对话。' : 'An earlier message was not confirmed. Check the conversation before retrying.')
                  : (isZh ? '还有一份保留草稿。' : 'Another unsent draft is retained.')}
              </span>
              <ActionButton label={named} variant="ghost" size="xs" touchTarget="comfortable" disabled={draftPending || sending || !!attachmentPending}
                onClick={() => {
                  if (hasDraftContent(drafts.get(owner))) setRestoreIntent(retained);
                  else if (drafts.restore(owner, retained.id)) {
                    const el = textareaRef.current;
                    const previousFocus = el?.ownerDocument.activeElement;
                    requestAnimationFrame(() => {
                      if (el?.isConnected && textareaRef.current === el &&
                          [el, el.ownerDocument.body, previousFocus].includes(el.ownerDocument.activeElement)) { el.focus({preventScroll:true}); el.setSelectionRange(el.value.length, el.value.length); }
                    });
                  }
                }}>{named}</ActionButton>
            </div>;
          })}
          {/* Attachments, flexible model controls, and a protected submit slot. */}
          <div className="orkeva-composer-controls mt-2.5">
            {/* Left: Extensible Scrollable `+` Button */}
            <IconButton
              ref={plusBtnRef}
              size="md"
              touchTarget="comfortable"
              label={plusLabel}
              aria-haspopup="dialog"
              aria-expanded={plusMenuOpen}
              aria-controls={plusMenuOpen && plusMenuPos ? plusDialogId : undefined}
              onClick={event => {
                if (plusMenuOpen) { plusPopup.close(true); return; }
                setProjectMenuOpen(false);
                setModeMenu(null);
                setFilePickerOpen(false);
                event.currentTarget.focus({ preventScroll: true });
                setPlusMenuPos(null);
                setPlusQuery('');
                setPlusMenuOpen(true);
              }}
              icon={<Plus className={`h-4 w-4 transition-transform duration-150 ${plusMenuOpen ? 'rotate-45' : ''}`} strokeWidth={1.9} />}
              className={`!rounded-full border ${plusMenuOpen
                ? 'border-[var(--border-strong)] bg-[var(--bg-active)] text-[var(--text-primary)]'
                : 'border-[var(--border-default)]'}`}
            />

            <div className="orkeva-composer-options">
              {effortLevels.length > 0 && (
                <ReasoningEffortPicker
                  levels={effortLevels}
                  value={reasoningEffort}
                  defaultEffort={activeModelMeta?.defaultEffort}
                  onChange={setReasoningEffort}
                />
              )}

              {activeModelMeta || (!loadingModelContext && enabledModels.length > 0) ? (
                <>
                  {!activeModelMeta && (
                    <span role="status" className="min-w-0 text-right text-ui-12px break-words text-[var(--text-muted)]">
                      {t('composer.taskModelUnavailable')}
                    </span>
                  )}
                  <ModelSelect
                    options={enabledModels}
                    value={activeModelMeta?.value ?? ''}
                    onChange={(value) => setPickedModel({ scope: modelScope, value })}
                    variant="ghost"
                    align="right"
                    className="orkeva-composer-model min-w-0"
                  />
                </>
              ) : !providerRead.confirmed && providerRead.phase === 'error' ? (
                <ProviderResourceFeedback resource="providers" focusAfterRetry={() => textareaRef.current?.focus({ preventScroll: true })} />
              ) : (
                <>
                  <span role="status" className="min-w-0 text-right text-ui-12px break-words text-[var(--text-muted)]">
                    {t(loadingModelContext ? 'composer.loadingModels' : 'composer.noEnabledModel')}
                  </span>
                  {!loadingModelContext && (
                    <ActionButton label={t('composer.configureModel')} variant="ghost" size="xs" touchTarget="comfortable"
                      onClick={() => openSettings('providers')} className="min-w-0 whitespace-normal break-words text-[var(--accent)]">
                      {t('composer.configureModel')}
                    </ActionButton>
                  )}
                </>
              )}
            </div>

            {generation.stop ? (
              <ChatStopButton control={generation.stop} feedbackId={stopFeedbackId} />
            ) : (
              <IconButton size="md" variant="primary" touchTarget="comfortable" label={t('composer.send')}
                icon={<ArrowUp className="h-4 w-4 stroke-[2.2]" />} fixedShortcut={sendConfirmation.shortcut} hintPlacement="above-end" disabled={!canSend} aria-busy={draftPending || undefined} onClick={() => void handleSend()}
                className="!size-8 !rounded-full !p-0" />
            )}
          </div>
        </div>
      </div>

      {/* Portal: Project Selector Dropdown */}
      {showProjectSelector &&
        projectMenuOpen &&
        projectMenuPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={projectMenuRef}
            style={{
              left: projectMenuPos.left,
              top: projectMenuPos.top,
              bottom: projectMenuPos.bottom,
            }}
            className="fixed z-[9998]"
          >
            <ComposerProjectPicker
              id={projectMenuId}
              projects={projects}
              selectedId={activeProject?.id ?? null}
              maxHeight={Math.max(0, window.innerHeight - (projectMenuPos.top ?? projectMenuPos.bottom ?? 0) - 12)}
              ownsKey={projectPopup.ownsKey}
              onTabBoundary={() => projectPopup.close(true)}
              onSelect={id => {
                if (projectPopup.ownsFocus() && projectPopup.close(true)) onProjectChange?.(id);
              }}
              onCreate={() => {
                if (projectPopup.ownsFocus() && projectPopup.close(true)) onAddProject?.(projectBtnRef.current);
              }}
            />
          </div>,
          document.body,
        )}

      {/* Execution mode is a choice menu, not a searchable chooser. */}
      {showModeSelector && modeMenu && typeof document !== 'undefined' && createPortal(
        <MenuSurface id={modeMenuId} anchor={modeMenu.anchor} returnFocus={modeMenu.anchor}
          openingEvent={modeMenu.openingEvent} initialFocus={modeMenu.initialFocus}
          label={isZh ? '执行模式' : 'Execution mode'} onDismiss={() => setModeMenu(null)}
          items={EXECUTION_MODES.map(option => ({
            id: option.id,
            label: isZh ? option.labelZh : option.labelEn,
            description: isZh ? option.descZh : option.descEn,
            icon: <option.icon className="h-3.5 w-3.5" strokeWidth={1.85} />,
            checked: option.id === executionMode,
            onSelect: () => setExecutionMode(option.id),
          }))} />,
        document.body,
      )}

      {/* Direct type-to-filter attachment popup. Clear is not an option. */}
      {plusMenuOpen && plusMenuPos && typeof document !== 'undefined' && createPortal(
        <div
          ref={plusMenuRef}
          id={plusDialogId}
          role="dialog"
          aria-label={plusLabel}
          onKeyDown={event => {
            stopPopupEvent(event);
            if (event.key !== 'Tab' || !plusPopup.ownsKey(event.nativeEvent)) return;
            if (!event.shiftKey && event.target === plusFilterInputRef.current && plusClearRef.current) {
              event.preventDefault(); plusClearRef.current.focus();
            } else if (event.shiftKey && event.target === plusClearRef.current) {
              event.preventDefault(); plusFilterInputRef.current?.focus();
            } else plusPopup.close(true);
          }}
          onKeyUp={stopPopupEvent}
          onMouseDown={stopPopupEvent}
          onClick={stopPopupEvent}
          style={{ left: plusMenuPos.left, top: plusMenuPos.top, bottom: plusMenuPos.bottom }}
          className="fixed z-[9998]"
        >
          <div className="orkeva-pop-in w-[min(224px,calc(100vw-20px))] overflow-hidden rounded-[16px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 shadow-[var(--shadow-dropdown)] focus-within:ring-1 focus-within:ring-[var(--accent)]">
            <input
              ref={plusFilterInputRef}
              data-popup-initial-focus=""
              type="text"
              role="combobox"
              aria-label={plusFilterLabel}
              aria-expanded={true}
              aria-autocomplete="list"
              aria-controls={plusMatches.listId}
              aria-activedescendant={plusMatches.activeOptionId}
              value={plusQuery}
              onChange={(event) => { plusMatches.reset(); setPlusQuery(event.target.value); }}
              {...plusComposition.bindings}
              onKeyDown={handlePlusFilterKeyDown}
              className="sr-only"
            />

            {plusQuery.length > 0 && (
              <div className="mb-1 flex items-center justify-between gap-1.5 rounded-lg bg-[var(--bg-surface)] px-2.5 py-1 text-ui-11px text-[var(--text-secondary)]">
                <span aria-hidden="true" className="truncate font-mono">{plusQuery}</span>
                <IconButton ref={plusClearRef} size="xs" label={t('common.clear')} icon={<X className="h-3 w-3" />}
                  onClick={clearPlusFilter} />
              </div>
            )}

            <div className="max-h-[260px] overflow-y-auto">
              <div ref={plusMatches.listRef} id={plusMatches.listId} role="listbox" aria-label={isZh ? '可用素材' : 'Available items'}
                className="space-y-0.5">
                {filteredPlusItems.map(item => {
                  const Icon = item.icon;
                  const selected = plusMatches.active?.id === item.id;
                  const option = plusMatches.optionId(item);
                  const details = isZh ? item.descZh : item.descEn;
                  return (
                    <button
                      key={item.id}
                      id={option}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      aria-label={isZh ? item.labelZh : item.labelEn}
                      aria-describedby={details ? option + '-description' : undefined}
                      tabIndex={-1}
                      onPointerMove={(event) => { if (event.pointerType !== 'touch' && plusPopup.ownsFocus()) plusMatches.highlight(item); }}
                      onMouseDown={(event) => { if (event.button === 0) event.preventDefault(); }}
                      onClick={() => choosePlusItem(item)}
                      className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                        selected
                          ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                          : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" strokeWidth={1.75} />
                      <div className="min-w-0">
                        <div className="truncate text-ui-13px font-medium">{isZh ? item.labelZh : item.labelEn}</div>
                        {details && <div id={option + '-description'} className="truncate text-ui-11px text-[var(--text-muted)]">{details}</div>}
                      </div>
                    </button>
                  );
                })}
              </div>
              {!filteredPlusItems.length && (
                <div role="status" className="px-3 py-4 text-center text-ui-11-5px text-[var(--text-muted)]">
                  {isZh ? '未找到匹配项' : 'No matches'}
                </div>
              )}
            </div>
          </div>
        </div>, document.body,
      )}
      {restoreIntent && <ConfirmDialog open
        title={restoreIntent.kind === 'unconfirmed' ? (isZh ? '切换到未确认草稿？' : 'Switch to unconfirmed draft?')
          : (isZh ? '切换到保留草稿？' : 'Switch to retained draft?')}
        description={isZh ? '当前草稿会单独保留，不会发送任何消息。' : 'Your current draft will be retained separately. No message is sent.'}
        cancelLabel={t('common.cancel')} confirmLabel={isZh ? '切换草稿' : 'Switch draft'}
        returnFocus={textareaRef.current}
        onConfirm={() => { if (drafts.restore(owner, restoreIntent.id)) drafts.reconcileProject(owner, contextProjectId); }}
        onClose={() => setRestoreIntent(null)} />}
      {starterIntent && <ConfirmDialog open
        title={isZh ? '替换当前草稿？' : 'Replace current draft?'}
        description={isZh ? '此操作将替换已输入的文本。附件、模型及思考强度将保留。'
          : 'This replaces the text you entered. Attachments, model and reasoning effort are kept.'}
        cancelLabel={t('common.cancel')} confirmLabel={isZh ? '替换文本' : 'Replace text'}
        returnFocus={textareaRef.current}
        onConfirm={() => {
          if (drafts.get(owner).revision.value !== starterIntent.revision) {
            notify(isZh ? '草稿已更改，未替换文本。' : 'The draft changed; its text was not replaced.', { kind: 'warning', announce: true });
            return;
          }
          if (drafts.get(owner).value !== starterIntent.text) {
            selectStarterEnd.current = true;
            setValue(starterIntent.text);
          }
        }}
        onClose={() => {
          if (drafts.get(owner).revision.value === starterIntent.revision) textareaRef.current?.setSelectionRange(...starterIntent.selection);
          setStarterIntent(null);
        }} />}
    </div>
  );
}
