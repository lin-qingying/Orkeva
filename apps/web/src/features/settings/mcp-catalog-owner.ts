import type { McpCatalogSnapshot } from '../../services/mcp-tool-catalog';
import { createOwnedSnapshotResource, type OwnedSnapshotState } from './owned-snapshot-resource';

export type McpCatalogState = Omit<OwnedSnapshotState<McpCatalogSnapshot, 'reconnect'>, 'pending'> & {
  reconnecting: boolean;
};

type CatalogRequests = {
  read(): Promise<McpCatalogSnapshot>;
  reconnect(): Promise<McpCatalogSnapshot>;
};

/** MCP retains its typed settings API, with shared snapshot/read-write ownership. */
export function createMcpCatalogResource(requests: CatalogRequests) {
  const resource = createOwnedSnapshotResource<McpCatalogSnapshot, 'reconnect', McpCatalogSnapshot>({
    read: requests.read,
    mutate: () => requests.reconnect(),
    snapshotFromReceipt: receipt => receipt,
  });
  let previous: ReturnType<typeof resource.getSnapshot> | undefined;
  let projected: McpCatalogState;
  return {
    ...resource,
    getSnapshot(): McpCatalogState {
      const current = resource.getSnapshot();
      if (previous !== current) {
        previous = current;
        const { pending, ...data } = current;
        projected = { ...data, reconnecting: pending === 'reconnect' };
      }
      return projected!;
    },
    reconnect: () => resource.mutate('reconnect'),
  };
}
