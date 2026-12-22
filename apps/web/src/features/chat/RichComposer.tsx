import { AssetImage } from '../../components/ui/AssetImage';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChatAttachment, Project, TaskSummary, ToolNodeKind } from '@orkeva/shared';
import {
  ArrowUp,
  AtSign,
  Check,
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
  Paperclip,
  PenTool,
  Plus,
  Search,
  Sparkles,
  Square,
  Terminal,
  Workflow,
  Wrench,
  X,
} from 'lucide-react';
import { ModelSelect } from '../../components/ui/ModelSelect';
import { useFixedEditorConfirmation } from '../../components/ui/fixed-editor-shortcut';
import { Tooltip } from '../../components/ui/Tooltip';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProviderStore } from '../../stores/providerStore';
import { useProjectStore } from '../../stores/projectStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { chooseFile } from '../../subsystems/file-chooser';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { useModelCatalog } from '../../subsystems/providers/useModelCatalog';
import { captureChatNode, resolveChatNode, remainingDraftAttachments, type ChatNodeReference } from './chat-node-reference';
import { configuredComposerModels, isTaskPlayback, resolveComposerModel, resolveTaskProject } from './composer-model';
import { ReasoningEffortPicker } from './ReasoningEffortPicker';
import { ComposerProjectPicker } from './ComposerProjectPicker';

export type ComposerModeHint = 'explore' | 'image_gen' | 'write' | 'review';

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

export async function chooseComposerAttachments(imagesOnly: boolean, returnFocus: HTMLElement | null, signal: AbortSignal) {
  return chooseFile({
    kind: 'open-files',
    accept: imagesOnly ? ['image/*'] : undefined,
    multiple: true,
    maxFiles: imagesOnly ? 4 : 6,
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

interface RichComposerProps {
  projectId: string | null;
  // Undefined for new tasks; null while an existing task is loading.
  taskModel?: Pick<TaskSummary, 'id' | 'projectId' | 'model'> | null;
  taskProject?: Project | null;
  onProjectChange?: (projectId: string) => void;
  onAddProject?: (trigger: HTMLButtonElement | null) => void;
  showProjectSelector?: boolean;
  showModeSelector?: boolean;
  placeholder?: string;
  size?: 'hero' | 'compact';
  externalDraft?: { text: string; seq: number } | null;
  onOpenCanvas?: () => void;
  onSpawnToolNode?: (toolKind: ToolNodeKind) => void;
  onStop?: () => void;
  onSubmit: (payload: ComposerSubmitPayload) => Promise<void> | void;
}

export function RichComposer({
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
  onOpenCanvas,
  onSpawnToolNode,
  onStop,
  onSubmit,
}: RichComposerProps) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);
  const { providers, options } = useModelCatalog();
  const enabledModels = useMemo(() => configuredComposerModels(options, providers), [options, providers]);
  const loadingModels = useProviderStore((s) => s.loading);
  const openSettings = useLayoutStore((s) => s.openSettings);

  const projects = useProjectStore((s) => s.projects);
  const settings = useSettingsStore((s) => s.settings);
  const loadingSettings = useSettingsStore((s) => s.loading);
  const loadingProjects = useProjectStore((s) => s.loading);
  const patchSettings = useSettingsStore((s) => s.patchSettings);
  const executionMode = settings?.canvas.executionMode ?? 'autopilot';

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const graph = useGraphStore((s) => s.graph);
  const selectedNodeId = useGraphStore((s) => s.selectedNodeId);
  const loadingTask = useGraphStore((s) => s.loadingTask);
  const visit = useGraphStore((s) => s.getTaskVisit());
  const sending = useGraphStore((s) => s.sendingMessage);
  const setFilePreview = useLayoutStore((s) => s.setFilePreview);

  const activeProject: Project | undefined = projects.find((p) => p.id === projectId);
  const [nodeReference, setNodeReference] = useState<ChatNodeReference | null>(null);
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
  }, [nodeReference]);

  const [value, setValue] = useState('');
  const [pickedModel, setPickedModel] = useState<{ scope: string; value: string }>();
  const [reasoningEffort, setReasoningEffort] = useState('');
  const [modeHint, setModeHint] = useState<ComposerModeHint | null>(null);

  // Portal-positioned dropdowns (zero CSS transform conflict!)
  const projectMenuId = useId();
  const projectPickerLabel = isZh ? '选择项目' : 'Select project';
  const browseProjectFilesLabel = isZh ? '浏览项目文件…' : 'Browse project files…';
  const browseProjectConfirmation = useFixedEditorConfirmation(browseProjectFilesLabel);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [projectMenuPos, setProjectMenuPos] = useState<AnchorPos | null>(null);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [modeMenuPos, setModeMenuPos] = useState<AnchorPos | null>(null);

  // Extensible scrollable `+` menu with direct type-to-search (no search box)
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [plusMenuPos, setPlusMenuPos] = useState<AnchorPos | null>(null);
  const [plusQuery, setPlusQuery] = useState('');
  const [plusActiveIdx, setPlusActiveIdx] = useState(0);

  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const chooser = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => {
    chooser.current?.abort();
    chooser.current = null;
  }, [activeTaskId, activeProject?.id, taskModel?.id]);
  const [fileQuery, setFileQuery] = useState('');
  const [fileResults, setFileResults] = useState<string[]>([]);
  const [fileActiveIdx, setFileActiveIdx] = useState(0);
  const [slashIdx, setSlashIdx] = useState(0);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const plusBtnRef = useRef<HTMLButtonElement>(null);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const plusFilterInputRef = useRef<HTMLInputElement>(null);
  const plusItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const projectBtnRef = useRef<HTMLButtonElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  const modeBtnRef = useRef<HTMLButtonElement>(null);
  const modeMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!externalDraft) return;
    setValue(externalDraft.text);
    setTimeout(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }, 20);
  }, [externalDraft?.seq]);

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
  }, [activeModelMeta?.defaultEffort, effortLevels, reasoningEffort]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const minH = size === 'hero' ? 60 : 38;
    const maxH = size === 'hero' ? 220 : 160;
    el.style.height = `${Math.min(maxH, Math.max(minH, el.scrollHeight))}px`;
  }, [value, size]);

  useEffect(() => {
    if (!filePickerOpen || !activeProject) return;
    let cancelled = false;
    void apiClient
      .searchProjectFiles(activeProject.id, fileQuery)
      .then((res) => {
        if (!cancelled) {
          setFileResults(res.files);
          setFileActiveIdx(0);
        }
      })
      .catch(() => {
        if (!cancelled) setFileResults([]);
      });
    return () => {
      cancelled = true;
    };
  }, [filePickerOpen, fileQuery, activeProject]);

  const refreshOpenMenuPositions = useCallback(() => {
    if (projectMenuOpen) {
      const width = Math.min(256, Math.max(0, window.innerWidth - 20));
      setProjectMenuPos(computePopoverAnchor(projectBtnRef.current, width, 238, 'left'));
    }
    if (modeMenuOpen) {
      setModeMenuPos(computePopoverAnchor(modeBtnRef.current, 264, 150, 'left'));
    }
    if (plusMenuOpen) {
      setPlusMenuPos(computePopoverAnchor(plusBtnRef.current, 224, 150, 'left'));
    }
  }, [modeMenuOpen, plusMenuOpen, projectMenuOpen]);

  useLayoutEffect(() => {
    refreshOpenMenuPositions();
  }, [refreshOpenMenuPositions]);

  const attachLocalFile = useCallback(async (file: File, signal?: AbortSignal) => {
    if (signal?.aborted) return;
    const mime = file.type || 'application/octet-stream';
    const isImage = mime.startsWith('image/');
    try {
      if (isImage) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('Read failed'));
          reader.readAsDataURL(file);
        });

        if (signal?.aborted) return;
        let assetUrl = dataUrl;
        if (activeTaskId) {
          const res = await apiClient.uploadTaskAsset(activeTaskId, {
            dataUrl,
            fileName: file.name,
            mimeType: mime,
          });
          assetUrl = res.asset.assetUrl;
        }

        if (signal?.aborted) return;
        setAttachments((prev) => [
          ...prev,
          {
            kind: 'image',
            label: file.name || 'pasted-image.png',
            value: assetUrl,
            assetUrl,
            mimeType: mime,
          },
        ]);
        return;
      }

      let inlineContent: string | undefined;
      if (
        (mime.startsWith('text/') ||
          mime.includes('json') ||
          mime.includes('xml') ||
          TEXT_LIKE_EXT.test(file.name)) &&
        file.size <= 128 * 1024
      ) {
        try {
          const text = await file.text();
          inlineContent = text.slice(0, 16000);
        } catch {
          inlineContent = undefined;
        }
      }

      if (signal?.aborted) return;
      setAttachments((prev) => [
        ...prev,
        {
          kind: 'file',
          label: file.name || 'attachment',
          value: file.name || 'attachment',
          mimeType: mime,
          content: inlineContent,
        },
      ]);
    } catch {
      if (!signal?.aborted) notify(isZh ? '附件读取失败' : 'Failed to attach file', { kind: 'error' });
    }
  }, [activeTaskId, isZh, notify]);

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
    const result = await chooseComposerAttachments(imagesOnly, plusBtnRef.current ?? textareaRef.current, signal);
    if (signal.aborted || result.status === 'cancelled') return;
    if (result.status === 'error') {
      notify(result.reason === 'too-many' ? t('fileChooser.tooMany')
        : result.reason === 'too-large' ? (isZh ? '文件超过 25 MiB' : 'File exceeds 25 MiB')
        : (isZh ? '无法选择文件' : 'Could not choose a file'), { kind: 'error' });
      return;
    }
    await Promise.all(result.files.map(file => attachLocalFile(file, signal)));
  }), [attachLocalFile, isZh, notify, runFileChoice, t]);

  // Extensible scrollable `+` menu items (currently: Add Image & Add File; more tools plug in seamlessly)
  const plusItems = useMemo<PlusMenuItem[]>(
    () => [
      {
        id: 'add_image',
        labelZh: '添加图片',
        labelEn: 'Add image',
        descZh: '附带截图或参考图',
        descEn: 'Attach screenshots or images',
        keywords: ['图片', '照片', '截图', '图像', 'image', 'photo', 'pic', 'img', 'tp'],
        icon: ImagePlus,
        onTrigger: () => {
          setPlusMenuOpen(false);
          setPlusQuery('');
          void chooseLocalAttachments(true);
        },
      },
      {
        id: 'add_file',
        labelZh: '添加文件',
        labelEn: 'Add file',
        descZh: '上传本地文档或代码文件',
        descEn: 'Attach local documents or code',
        keywords: ['文件', '附件', '文档', '代码', 'file', 'doc', 'attach', 'upload', 'wj'],
        icon: FilePlus2,
        onTrigger: () => {
          setPlusMenuOpen(false);
          setPlusQuery('');
          void chooseLocalAttachments(false);
        },
      },
    ],
    [chooseLocalAttachments],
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

  useEffect(() => {
    setPlusActiveIdx(0);
  }, [plusQuery, plusMenuOpen]);

  useEffect(() => {
    if (plusMenuOpen) {
      plusItemRefs.current[plusActiveIdx]?.scrollIntoView({ block: 'nearest' });
    }
  }, [plusActiveIdx, plusMenuOpen]);

  useEffect(() => {
    if (!plusMenuOpen) return;
    const timer = setTimeout(() => plusFilterInputRef.current?.focus(), 10);
    return () => clearTimeout(timer);
  }, [plusMenuOpen]);

  const handlePlusFilterKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (plusQuery) {
        setPlusQuery('');
      } else {
        setPlusMenuOpen(false);
        textareaRef.current?.focus();
      }
      return;
    }
    if (e.key === 'ArrowDown' && filteredPlusItems.length > 0) {
      e.preventDefault();
      setPlusActiveIdx((i) => (i + 1) % filteredPlusItems.length);
      return;
    }
    if (e.key === 'ArrowUp' && filteredPlusItems.length > 0) {
      e.preventDefault();
      setPlusActiveIdx((i) => (i - 1 + filteredPlusItems.length) % filteredPlusItems.length);
      return;
    }
    if (e.key === 'Enter' && filteredPlusItems[plusActiveIdx]) {
      e.preventDefault();
      filteredPlusItems[plusActiveIdx]!.onTrigger();
    }
  };

  useEffect(() => {
    if (!filePickerOpen && !plusMenuOpen && !projectMenuOpen && !modeMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (filePickerOpen && pickerRef.current && !pickerRef.current.contains(target)) {
        setFilePickerOpen(false);
      }
      if (
        plusMenuOpen &&
        plusBtnRef.current &&
        !plusBtnRef.current.contains(target) &&
        plusMenuRef.current &&
        !plusMenuRef.current.contains(target)
      ) {
        setPlusMenuOpen(false);
        setPlusQuery('');
      }
      if (
        projectMenuOpen &&
        projectBtnRef.current &&
        !projectBtnRef.current.contains(target) &&
        projectMenuRef.current &&
        !projectMenuRef.current.contains(target)
      ) {
        setProjectMenuOpen(false);
      }
      if (
        modeMenuOpen &&
        modeBtnRef.current &&
        !modeBtnRef.current.contains(target) &&
        modeMenuRef.current &&
        !modeMenuRef.current.contains(target)
      ) {
        setModeMenuOpen(false);
      }
    };
    const closeProjectOnFocusLeave = (e: FocusEvent) => {
      const target = e.target as Node;
      if (projectMenuOpen && projectMenuRef.current && !projectMenuRef.current.contains(target) &&
          !projectBtnRef.current?.contains(target)) {
        setProjectMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (modeMenuOpen) setModeMenuOpen(false);
      }
    };

    document.addEventListener('focusin', closeProjectOnFocusLeave);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', refreshOpenMenuPositions);
    window.addEventListener('scroll', refreshOpenMenuPositions, true);
    return () => {
      document.removeEventListener('focusin', closeProjectOnFocusLeave);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', refreshOpenMenuPositions);
      window.removeEventListener('scroll', refreshOpenMenuPositions, true);
    };
  }, [filePickerOpen, modeMenuOpen, plusMenuOpen, projectMenuOpen, refreshOpenMenuPositions]);

  const setExecutionMode = (next: 'autopilot' | 'plan_first') => {
    if (!settings) return;
    void patchSettings({ canvas: { executionMode: next } });
  };

  const activeModeOption =
    EXECUTION_MODES.find((m) => m.id === executionMode) ?? EXECUTION_MODES[0]!;
  const ActiveModeIcon = activeModeOption.icon;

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

  useEffect(() => {
    setSlashIdx(0);
  }, [slashMatches.length, value]);

  const applySlashCommand = (item: SlashCommandItem) => {
    setValue('');
    if (item.executionMode) {
      setExecutionMode(item.executionMode);
      setTimeout(() => textareaRef.current?.focus(), 10);
      return;
    }
    if (item.modeHint) {
      setModeHint(item.modeHint);
      setTimeout(() => textareaRef.current?.focus(), 10);
      return;
    }
    if (item.action === 'open_canvas') {
      onOpenCanvas?.();
      return;
    }
    if (item.action === 'tool_terminal') {
      onSpawnToolNode?.('terminal');
      return;
    }
    if (item.action === 'tool_browser') {
      onSpawnToolNode?.('browser');
      return;
    }
    if (item.action === 'tool_database') {
      onSpawnToolNode?.('database');
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imageItem = items.find((it) => it.type.startsWith('image/'));
    if (imageItem) {
      const file = imageItem.getAsFile();
      if (file) {
        e.preventDefault();
        void attachLocalFile(file);
      }
    }
  };

  const handleAddRepoFile = (relPath: string) => {
    setAttachments(prev => prev.some(a => a.kind === 'file' && a.value === relPath) ? prev :
      [...prev, { kind: 'file', label: relPath, value: relPath }]);
    setFilePickerOpen(false);
    setFileQuery('');
    textareaRef.current?.focus();
  };

  const playbackOnly = attachments.length === 0 && isTaskPlayback(value, taskModel?.id, graph);
  const canSend = !sending && (playbackOnly || (Boolean(activeModelMeta) && Boolean(value.trim() || attachments.length)));
  const handleSend = async () => {
    if (!canSend) return;
    const state = useGraphStore.getState();
    if (state.sendingMessage) return;
    if (taskModel && (state.activeTaskId !== taskModel.id || state.getTaskVisit() !== visit)) return;
    const explicitNode = resolveChatNode({ ...state, visit: state.getTaskVisit() }, nodeReference);
    if (nodeReference && !explicitNode) {
      setNodeReference(null);
      return;
    }
    const trimmed = value.trim();
    const prevValue = value;
    const prevAttachments = attachments;
    const prevModeHint = modeHint;
    const payload: ComposerSubmitPayload = {
      content: trimmed || (isZh ? '请结合我附带的素材进行分析。' : 'Analyze the attached items.'),
      model: activeModelMeta?.value ?? '',
      reasoningEffort: reasoningEffort || undefined,
      executionMode,
      modeHint: modeHint ?? undefined,
      attachments,
      ...(explicitNode && { selectedNodeId: explicitNode.id }),
    };
    const sameVisit = () => {
      const now = useGraphStore.getState();
      return !taskModel || (now.activeTaskId === taskModel.id && now.getTaskVisit() === visit);
    };
    // A referenced draft stays visible until success; a failure needs no rollback.
    // Ordinary task chat keeps its existing optimistic clear.
    const emptyAttachments: ChatAttachment[] = [];
    if (!explicitNode) {
      setValue('');
      setAttachments(emptyAttachments);
      setModeHint(null);
    }
    try {
      await onSubmit(payload);
      if (explicitNode && sameVisit()) {
        setValue(current => current === prevValue ? '' : current);
        setAttachments(current => remainingDraftAttachments(current, prevAttachments));
        setModeHint(current => current === prevModeHint ? null : current);
        setNodeReference(current => current === nodeReference ? null : current);
      }
    } catch {
      if (explicitNode || !sameVisit()) return;
      setValue(current => current === '' ? prevValue : current);
      setAttachments(current => current === emptyAttachments ? prevAttachments : current);
      setModeHint(current => current ?? prevModeHint);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashMatches.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIdx((i) => (i + 1) % slashMatches.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIdx((i) => (i - 1 + slashMatches.length) % slashMatches.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        applySlashCommand(slashMatches[slashIdx]!);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setValue('');
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSend();
    } else if (e.key === '@' && activeProject) {
      // Only trigger repo file mention picker at start of input or after whitespace
      // so users can freely type emails (a@b.com), scoped packages, or decorators.
      const currentVal = e.currentTarget.value;
      const cursor = e.currentTarget.selectionStart ?? currentVal.length;
      const prevChar = cursor > 0 ? currentVal[cursor - 1] : '';
      if (!prevChar || /\s/.test(prevChar)) {
        e.preventDefault();
        setFilePickerOpen(true);
        setFileQuery('');
        setFileActiveIdx(0);
      }
    }
  };

  const openProjectFileBrowser = (suggestedRelativePath?: string) => {
    if (!activeProject || chooser.current) return;
    const id = activeProject.id;
    setFilePickerOpen(false);
    void runFileChoice(async signal => {
      const result = await chooseComposerProjectFile(id, textareaRef.current, signal, suggestedRelativePath);
      if (signal.aborted) return;
      if (result.status === 'selected') handleAddRepoFile(result.relativePath);
      else if (result.status === 'error' && !result.reported) notify(isZh ? '无法选择项目文件' : 'Could not choose a project file', { kind: 'error' });
    });
  };

  const handlePickerKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (activeProject && browseProjectConfirmation.matches(e.nativeEvent)) {
      e.preventDefault();
      openProjectFileBrowser();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setFilePickerOpen(false);
      textareaRef.current?.focus();
    } else if (e.key === 'ArrowDown' && fileResults.length > 0) {
      e.preventDefault();
      setFileActiveIdx((i) => (i + 1) % fileResults.length);
    } else if (e.key === 'ArrowUp' && fileResults.length > 0) {
      e.preventDefault();
      setFileActiveIdx((i) => (i - 1 + fileResults.length) % fileResults.length);
    } else if (e.key === 'Enter' && fileResults[fileActiveIdx]) {
      e.preventDefault();
      openProjectFileBrowser(fileResults[fileActiveIdx]!);
    }
  };

  const showTopShelf = showProjectSelector || showModeSelector;
  const activeHintMeta = modeHint ? HINT_META[modeHint] : null;
  const ActiveHintIcon = activeHintMeta?.icon;

  return (
    <div className="relative w-full">
      {/* Inline `/` Slash Command Menu (anchored cleanly above the entire composer) */}
      {slashMatches.length > 0 && (
        <div className="orkeva-pop-in absolute right-0 bottom-full left-0 z-40 mb-2 max-h-[280px] overflow-y-auto rounded-[18px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 shadow-[var(--shadow-dropdown)]">
          <div className="px-2.5 py-1 text-[10.5px] font-medium text-[var(--text-muted)]">
            {isZh ? '快捷指令' : 'Slash commands'}
          </div>
          {slashMatches.map((item, idx) => {
            const Icon = item.icon;
            const active = idx === slashIdx;
            return (
              <button
                key={item.id}
                type="button"
                onMouseEnter={() => setSlashIdx(idx)}
                onClick={() => applySlashCommand(item)}
                className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left transition ${
                  active ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[12px] font-medium text-[var(--text-primary)]">
                        {item.cmd}
                      </span>
                      <span className="text-[12px] text-[var(--text-secondary)]">
                        {isZh ? item.labelZh : item.labelEn}
                      </span>
                    </div>
                    <div className="truncate text-[11px] text-[var(--text-muted)]">
                      {isZh ? item.descZh : item.descEn}
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Inline `@` Repository File Picker */}
      {filePickerOpen && activeProject && (
        <div
          ref={pickerRef}
          className="orkeva-pop-in absolute right-0 bottom-full left-0 z-40 mb-2 overflow-hidden rounded-[18px] border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-dropdown)]"
        >
          <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2">
            <AtSign className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <input
              type="text"
              autoFocus
              value={fileQuery}
              onChange={(e) => setFileQuery(e.target.value)}
              onKeyDown={handlePickerKeyDown}
              placeholder={t('composer.searchFiles')}
              className="w-full bg-transparent text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none"
            />
            <button
              type="button"
              onClick={() => setFilePickerOpen(false)}
              className="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="max-h-52 overflow-y-auto p-1.5">
            {fileResults.length === 0 ? (
              <div className="px-3 py-4 text-center text-[11.5px] text-[var(--text-muted)]">
                {t('composer.noFilesFound')}
              </div>
            ) : (
              fileResults.map((f, idx) => (
                <button
                  key={f}
                  type="button"
                  onMouseEnter={() => setFileActiveIdx(idx)}
                  onClick={() => openProjectFileBrowser(f)}
                  className={`flex w-full cursor-pointer items-center rounded-lg px-2.5 py-1.5 text-left font-mono text-[11.5px] transition ${
                    idx === fileActiveIdx
                      ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span className="truncate">{f}</span>
                </button>
              ))
            )}
          </div>
          <div className="border-t border-[var(--border-subtle)] p-1.5">
            <button type="button" onClick={() => openProjectFileBrowser()} {...browseProjectConfirmation.triggerProps}
              className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--accent)]">
              <FolderOpen size={14} aria-hidden />
              {browseProjectFilesLabel}
            </button>
          </div>
        </div>
      )}

      {/* Integrated Two-Tier Sculpted Composer Frame */}
      <div
        style={{ boxShadow: 'var(--shadow-composer)' }}
        className="overflow-hidden rounded-[22px] border border-[var(--border-default)] bg-[var(--bg-surface)] transition-colors duration-150 focus-within:border-[var(--border-strong)]"
      >
        {/* Top Recessed Context Shelf: Project Selector & Execution Mode */}
        {showTopShelf && (
          <div className="flex items-center justify-between gap-2 px-3 py-1.5">
            <div className="flex min-w-0 items-center gap-1">
              {showProjectSelector && (
                <button
                  ref={projectBtnRef}
                  type="button"
                  data-composer-project-trigger
                  aria-label={projectPickerLabel}
                  aria-description={activeProject?.name}
                  aria-haspopup="dialog"
                  aria-expanded={projectMenuOpen}
                  aria-controls={projectMenuOpen ? projectMenuId : undefined}
                  onClick={() => {
                    setModeMenuOpen(false);
                    setPlusMenuOpen(false);
                    setFilePickerOpen(false);
                    setProjectMenuOpen((v) => !v);
                  }}
                  className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[12px] transition outline-none ${
                    projectMenuOpen
                      ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                      : activeProject
                        ? 'font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" strokeWidth={1.85} />
                  <span className="max-w-[160px] truncate">
                    {activeProject?.name ?? `${projectPickerLabel}…`}
                  </span>
                  <ChevronDown
                    className={`h-3 w-3 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
                      projectMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>
              )}

              {showProjectSelector && showModeSelector && (
                <span className="mx-0.5 h-3.5 w-px bg-[var(--border-default)]" aria-hidden />
              )}

              {showModeSelector && (
                <button
                  ref={modeBtnRef}
                  type="button"
                  onClick={() => {
                    setProjectMenuOpen(false);
                    setPlusMenuOpen(false);
                    setModeMenuOpen((v) => !v);
                  }}
                  className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[12px] transition outline-none ${
                    modeMenuOpen
                      ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                      : executionMode === 'plan_first'
                        ? 'font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <ActiveModeIcon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} />
                  <span>{isZh ? activeModeOption.labelZh : activeModeOption.labelEn}</span>
                  <ChevronDown
                    className={`h-3 w-3 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
                      modeMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>
              )}
            </div>

            {/* Quiet Git Branch Indicator on Welcome Hero */}
            {showProjectSelector && activeProject?.gitStatus?.branch && (
              <div className="hidden items-center gap-1.5 pr-1 font-mono text-[11px] text-[var(--text-muted)] sm:flex">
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
          {/* A canvas selection offers a reference; only an explicit choice attaches it to this message. */}
          {(attachments.length > 0 || activeHintMeta || offeredNode || boundNode) && (
            <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
              {boundNode ? (
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-default)] px-2 py-0.5 text-[11px]">
                  <Layers className="h-3 w-3 text-[var(--accent)]" />
                  <span>{isZh ? '本条消息引用：' : 'This message references:'}</span>
                  <span className="max-w-[180px] truncate" title={boundNode.id}>{boundNode.title} ({boundNode.id})</span>
                  <button type="button" disabled={sending}
                    aria-label={isZh ? '移除节点引用' : 'Remove node reference'}
                    onClick={() => setNodeReference(null)}>
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ) : offeredNode && (
                <button type="button" disabled={sending}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-default)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                  onClick={() => setNodeReference(offered)}>
                  <Layers className="h-3 w-3" />
                  <span>{isZh ? '引用到本条消息：' : 'Reference in this message:'}</span>
                  <span className="max-w-[180px] truncate" title={offeredNode.id}>{offeredNode.title} ({offeredNode.id})</span>
                </button>
              )}

              {activeHintMeta && ActiveHintIcon && (
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                  <ActiveHintIcon className="h-3 w-3" />
                  <span>{isZh ? activeHintMeta.zh : activeHintMeta.en}</span>
                  <button
                    type="button"
                    onClick={() => setModeHint(null)}
                    className="cursor-pointer rounded-full hover:opacity-70"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              )}

              {attachments.map((att, idx) =>
                att.kind === 'image' && att.assetUrl ? (
                  <div
                    key={`${att.value}-${idx}`}
                    className="group relative h-11 w-11 overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-input)]"
                  >
                    <AssetImage src={att.assetUrl} alt={att.label} className="h-full w-full object-cover" />
                    <button
                      type="button"
                      onClick={() => setAttachments((p) => p.filter((_, i) => i !== idx))}
                      className="absolute top-0.5 right-0.5 flex h-4 w-4 cursor-pointer items-center justify-center rounded-full bg-black/70 text-white opacity-0 transition group-hover:opacity-100"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                ) : (
                  <span
                    key={`${att.value}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
                  >
                    <Paperclip className="h-3 w-3 text-[var(--text-muted)]" />
                    <button
                      type="button"
                      onClick={() => {
                        if (activeProject && att.kind === 'file' && !att.content) {
                          setFilePreview({ projectId: activeProject.id, path: att.value });
                        }
                      }}
                      className="max-w-[160px] cursor-pointer truncate hover:text-[var(--text-primary)]"
                    >
                      {att.label}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAttachments((p) => p.filter((_, i) => i !== idx))}
                      className="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                ),
              )}
            </div>
          )}

          {/* Prompt Textarea */}
          <textarea
            ref={textareaRef}
            value={value}
            readOnly={sending && Boolean(nodeReference)}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={placeholder ?? t('composer.placeholderActive')}
            rows={size === 'hero' ? 2 : 1}
            className={`w-full resize-none bg-transparent text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none ${
              size === 'hero'
                ? 'px-0.5 text-[14.5px] leading-[1.6]'
                : 'px-0.5 text-[13.5px] leading-[1.55]'
            }`}
          />

          {/* Bottom Control Row (Unified h-8 Rhythm) */}
          <div className="mt-2.5 flex items-center justify-between gap-2">
            {/* Left: Extensible Scrollable `+` Button */}
            <button
              ref={plusBtnRef}
              type="button"
              onClick={() => {
                setProjectMenuOpen(false);
                setModeMenuOpen(false);
                setPlusMenuOpen((v) => {
                  if (v) setPlusQuery('');
                  return !v;
                });
              }}
              aria-label={isZh ? '添加素材或工具' : 'Add items'}
              className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border transition outline-none ${
                plusMenuOpen
                  ? 'border-[var(--border-strong)] bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Plus
                className={`h-4 w-4 transition-transform duration-150 ${
                  plusMenuOpen ? 'rotate-45' : ''
                }`}
                strokeWidth={1.9}
              />
            </button>

            {/* Right: Standalone Reasoning Effort (left) -> Standalone Model Select (right) -> Send/Stop */}
            <div className="flex items-center gap-1">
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
                    <span role="status" className="text-[12px] text-[var(--text-muted)]">
                      {t('composer.taskModelUnavailable')}
                    </span>
                  )}
                  <ModelSelect
                    options={enabledModels}
                    value={activeModelMeta?.value ?? ''}
                    onChange={(value) => setPickedModel({ scope: modelScope, value })}
                    variant="ghost"
                    align="right"
                    className="max-w-[180px]"
                  />
                </>
              ) : (
                <>
                  <span role="status" className="text-[12px] text-[var(--text-muted)]">
                    {t(loadingModelContext ? 'composer.loadingModels' : 'composer.noEnabledModel')}
                  </span>
                  {!loadingModelContext && (
                    <button
                      type="button"
                      onClick={() => openSettings('providers')}
                      className="cursor-pointer rounded-full px-2 py-1 text-[12px] text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                    >
                      {t('composer.configureModel')}
                    </button>
                  )}
                </>
              )}

              {sending && onStop ? (
                <Tooltip content={isZh ? '停止生成' : 'Stop generating'}>
                  <button
                    type="button"
                    onClick={onStop}
                    aria-label={isZh ? '停止生成' : 'Stop generating'}
                    className="ml-0.5 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] transition active:scale-95 hover:bg-[var(--btn-primary-hover)]"
                  >
                    <Square className="h-3 w-3 fill-current" />
                  </button>
                </Tooltip>
              ) : (
                <button
                  type="button"
                  disabled={!canSend}
                  onClick={() => void handleSend()}
                  aria-label={t('composer.send')}
                  className="ml-0.5 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] transition active:scale-95 hover:bg-[var(--btn-primary-hover)] disabled:cursor-not-allowed disabled:opacity-25"
                >
                  <ArrowUp className="h-4 w-4 stroke-[2.2]" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Portal: Project Selector Dropdown */}
      {projectMenuOpen &&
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
              onSelect={(id) => {
                onProjectChange?.(id);
                setProjectMenuOpen(false);
                projectBtnRef.current?.focus({ preventScroll: true });
              }}
              onDismiss={() => {
                setProjectMenuOpen(false);
                projectBtnRef.current?.focus({ preventScroll: true });
              }}
              onCreate={() => {
                setProjectMenuOpen(false);
                onAddProject?.(projectBtnRef.current);
              }}
            />
          </div>,
          document.body,
        )}

      {/* Portal: Execution Mode Dropdown (Pure 2-Mode Orkeva Orchestration) */}
      {modeMenuOpen &&
        modeMenuPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={modeMenuRef}
            style={{
              left: modeMenuPos.left,
              top: modeMenuPos.top,
              bottom: modeMenuPos.bottom,
            }}
            className="fixed z-[9998]"
          >
            <div className="orkeva-pop-in w-[264px] overflow-hidden rounded-[16px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 shadow-[var(--shadow-dropdown)]">
              <div className="space-y-0.5">
                {EXECUTION_MODES.map((opt) => {
                  const Icon = opt.icon;
                  const selected = opt.id === executionMode;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setExecutionMode(opt.id);
                        setModeMenuOpen(false);
                      }}
                      className={`flex w-full cursor-pointer items-start justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition ${
                        selected
                          ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                          : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <div className="flex min-w-0 items-start gap-2.5">
                        <Icon
                          className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                            selected ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)]'
                          }`}
                          strokeWidth={1.85}
                        />
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-medium">
                            {isZh ? opt.labelZh : opt.labelEn}
                          </div>
                          <div className="mt-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
                            {isZh ? opt.descZh : opt.descEn}
                          </div>
                        </div>
                      </div>
                      {selected && (
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Portal: Scrollable, Direct Type-to-Search `+` Popover (No Search Box, No "More" Submenu) */}
      {plusMenuOpen &&
        plusMenuPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={plusMenuRef}
            style={{
              left: plusMenuPos.left,
              top: plusMenuPos.top,
              bottom: plusMenuPos.bottom,
            }}
            className="fixed z-[9998]"
          >
            <div className="orkeva-pop-in w-[224px] overflow-hidden rounded-[16px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 shadow-[var(--shadow-dropdown)]">
              {/* Visually hidden input captures direct English & Chinese IME typing without showing a search box */}
              <input
                ref={plusFilterInputRef}
                type="text"
                value={plusQuery}
                onChange={(e) => setPlusQuery(e.target.value)}
                onKeyDown={handlePlusFilterKeyDown}
                aria-label={isZh ? '直接输入筛选菜单项' : 'Type to filter items'}
                className="sr-only"
              />

              {plusQuery.length > 0 && (
                <div className="mb-1 flex items-center justify-between gap-1.5 rounded-lg bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]">
                  <span className="truncate font-mono">{plusQuery}</span>
                  <button
                    type="button"
                    onClick={() => setPlusQuery('')}
                    className="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}

              <div className="max-h-[260px] overflow-y-auto space-y-0.5">
                {filteredPlusItems.length === 0 ? (
                  <div className="px-3 py-4 text-center text-[11.5px] text-[var(--text-muted)]">
                    {isZh ? '未找到匹配项' : 'No matches'}
                  </div>
                ) : (
                  filteredPlusItems.map((item, idx) => {
                    const Icon = item.icon;
                    const active = idx === plusActiveIdx;
                    return (
                      <button
                        key={item.id}
                        ref={(el) => {
                          plusItemRefs.current[idx] = el;
                        }}
                        type="button"
                        onMouseEnter={() => setPlusActiveIdx(idx)}
                        onClick={item.onTrigger}
                        className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                          active
                            ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                            : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        <Icon
                          className="h-4 w-4 shrink-0 text-[var(--text-secondary)]"
                          strokeWidth={1.75}
                        />
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-medium">
                            {isZh ? item.labelZh : item.labelEn}
                          </div>
                          {(item.descZh || item.descEn) && (
                            <div className="truncate text-[11px] text-[var(--text-muted)]">
                              {isZh ? item.descZh : item.descEn}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
