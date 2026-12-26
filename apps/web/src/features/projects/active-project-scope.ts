import { useShallow } from 'zustand/react/shallow';
import { captureActiveProjectScope, ownsActiveProjectScope } from '../../stores/active-task-project';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';

export function useActiveProjectScope() {
  const route = useLayoutStore(state => state.route);
  const scope = useGraphStore(useShallow(captureActiveProjectScope));
  return route.kind === 'task' && scope?.taskId === route.taskId ? scope : null;
}

export function isCurrentActiveProjectScope(scope: ReturnType<typeof captureActiveProjectScope>) {
  const route = useLayoutStore.getState().route;
  return ownsActiveProjectScope(scope, useGraphStore.getState(), route.kind === 'task' ? route.taskId : null);
}
