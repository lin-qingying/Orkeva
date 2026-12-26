import { create } from 'zustand';
import { useSettingsStore } from './settingsStore';
import { applyMcpServerIntent, readMcpServerReceipt, type McpServerIntent } from './mcp-server-intents';

interface McpConfigState {
  mcpPending: readonly McpServerIntent[];
  mcpErrors: Readonly<Record<string, 'toggle' | 'remove'>>;
  mcpAddFailed: boolean;
  patchMcpServers(intent: McpServerIntent): Promise<boolean>;
}
let sequence = 0;
const latest = new Map<string, number>();

/** UI metadata lives with the MCP configuration resource, not the settings
 * page instance. Persistence, serialization and optimistic replay belong to
 * the single shared confirmed-settings transaction entry. */
export const useMcpConfigStore = create<McpConfigState>((set,get)=>({
  mcpPending: [], mcpErrors: {}, mcpAddFailed: false,
  async patchMcpServers(intent) {
    // Copy the submitted resource identity; later caller edits are new
    // intentions, not mutations of an in-flight builder.
    intent={...intent,server:{...intent.server,args:[...intent.server.args],env:{...intent.server.env}}};
    const current = useSettingsStore.getState().settings;
    if (!current || get().mcpPending.some(item=>item.kind!=='toggle') ||
        !applyMcpServerIntent(current.mcpServers,intent)) return false;
    const id=intent.server.id, ticket=++sequence;
    latest.set(id,ticket);
    set(state=>{
      const errors={...state.mcpErrors};delete errors[id];
      return {mcpPending:[...state.mcpPending,intent],mcpErrors:errors,
        ...(intent.kind==='add'&&{mcpAddFailed:false})};
    });
    let accepted=false;
    try {
      accepted=await useSettingsStore.getState().patchSettingsIntent(confirmed=>{
        const base=readMcpServerReceipt(confirmed.mcpServers);
        const replacement=base && applyMcpServerIntent(base,intent);
        return replacement ? {mcpServers:replacement} : null;
      });
    } catch {
      // The UI must not report an unacknowledged configuration write as saved.
    } finally {
      set(state=>{
        const errors={...state.mcpErrors};
        if(latest.get(id)===ticket){
          latest.delete(id);
          if(!accepted && intent.kind!=='add')errors[id]=intent.kind;
        }
        return {mcpPending:state.mcpPending.filter(item=>item!==intent),mcpErrors:errors,
          ...(intent.kind==='add'&&{mcpAddFailed:!accepted})};
      });
    }
    return accepted;
  },
}));
