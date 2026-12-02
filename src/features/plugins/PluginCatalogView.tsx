import { useCallback, useEffect, useMemo, useState } from "react";
import { Plug, RefreshCw, Search, ShieldCheck, Plus, Trash2 } from "lucide-react";
import type { GatewayStatus } from "../../types/gateway";
import type { UiLanguage } from "../../i18n";
import { listPluginCatalog, registerPluginDeclaration, removePluginDeclaration } from "../../services/gateway/client";
import { tpm } from "../../i18n-plugin-management";
import { tp } from "../../i18n-plugins";

export type PluginCatalogRecord = {
  id: string;
  name: string;
  description: string;
  kind: "mcp";
  origin: "private" | "local" | "community";
  transport: "stdio" | "streamable_http";
  capabilities: string[];
  connection_state: "not_verified";
  execution_enabled: false;
};

export type PluginCatalogResponse = {
  protocol: "MAESTRO-PLUGINS-CATALOG-READONLY-V1";
  status: "configured" | "not_configured";
  plugins: PluginCatalogRecord[];
};

type Props = {
  language: UiLanguage;
  gatewayStatus: GatewayStatus;
  gatewayUrl: string;
  withFreshSession: <T>(fn: (session: string) => Promise<T>) => Promise<T>;
};

export default function PluginCatalogView({ language, gatewayStatus, gatewayUrl, withFreshSession }: Props) {
  const [catalog, setCatalog] = useState<PluginCatalogResponse | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [search, setSearch] = useState("");
  const [revision, setRevision] = useState(0);
  const [showAdd, setShowAdd] = useState(false);
  const [mutationPending, setMutationPending] = useState(false);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [draft, setDraft] = useState({
    id: "", name: "", description: "", origin: "private" as PluginCatalogRecord["origin"],
    transport: "stdio" as PluginCatalogRecord["transport"],
  });

  const refresh = useCallback(() => setRevision(current => current + 1), []);

  useEffect(() => {
    let current = true;
    if (gatewayStatus !== "online") {
      setCatalog(null);
      setPending(false);
      return () => { current = false; };
    }
    setPending(true);
    setFailed(false);
    void withFreshSession(session => listPluginCatalog(gatewayUrl, session))
      .then(response => { if (current) setCatalog(response); })
      .catch(() => { if (current) { setCatalog(null); setFailed(true); } })
      .finally(() => { if (current) setPending(false); });
    return () => { current = false; };
  }, [gatewayStatus, gatewayUrl, revision, withFreshSession]);

  const addDeclaration = async () => {
    if (mutationPending || gatewayStatus !== "online") return;
    setMutationPending(true);
    setMutationError(null);
    try {
      await withFreshSession(token => registerPluginDeclaration(gatewayUrl, token, {
        id: draft.id.trim(), name: draft.name.trim(), description: draft.description.trim(),
        kind: "mcp", origin: draft.origin, transport: draft.transport, capabilities: [],
      }));
      setDraft({ id: "", name: "", description: "", origin: "private", transport: "stdio" });
      setShowAdd(false);
      refresh();
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : tpm(language, "operationFailed"));
    } finally { setMutationPending(false); }
  };

  const removeDeclaration = async (record: PluginCatalogRecord) => {
    if (mutationPending || gatewayStatus !== "online") return;
    if (!window.confirm(tpm(language, "removeConfirm"))) return;
    setMutationPending(true);
    setMutationError(null);
    try {
      await withFreshSession(token => removePluginDeclaration(gatewayUrl, token, record.id));
      refresh();
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : tpm(language, "operationFailed"));
    } finally { setMutationPending(false); }
  };

  const plugins = useMemo(() => {
    const value = search.trim().toLocaleLowerCase();
    return (catalog?.plugins ?? []).filter(item =>
      !value || [item.name, item.description, item.origin, ...item.capabilities]
        .some(part => part.toLocaleLowerCase().includes(value))
    );
  }, [catalog, search]);

  return (
    <section className="page maestroPlugins" aria-label={tp(language, "title")}>
      <small>{tp(language, "eyebrow")}</small>
      <h2><Plug size={23} aria-hidden="true" /> {tp(language, "title")}</h2>
      <p>{tp(language, "description")}</p>
      <div className="maestroPluginsNote"><ShieldCheck size={16}/>{tp(language, "readOnly")}</div>
      <p className="maestroPluginManagementNotice">{tpm(language, "metadataOnly")}</p>
      <button type="button" className="maestroPluginAdd" onClick={() => setShowAdd(value => !value)}
        disabled={gatewayStatus !== "online" || mutationPending}>
        <Plus size={16}/>{tpm(language, "add")}
      </button>
      {showAdd && <form className="maestroPluginForm" onSubmit={event => { event.preventDefault(); void addDeclaration(); }}>
        <label>{tpm(language, "id")}
          <input value={draft.id} required maxLength={96} pattern="[A-Za-z0-9][A-Za-z0-9._-]{0,95}"
            onChange={event => setDraft(value => ({...value, id: event.target.value}))}/>
        </label>
        <label>{tpm(language, "name")}
          <input value={draft.name} required maxLength={100}
            onChange={event => setDraft(value => ({...value, name: event.target.value}))}/>
        </label>
        <label>{tpm(language, "description")}
          <input value={draft.description} maxLength={500}
            onChange={event => setDraft(value => ({...value, description: event.target.value}))}/>
        </label>
        <label>{tpm(language, "origin")}
          <select value={draft.origin} onChange={event => setDraft(value => ({...value, origin: event.target.value as PluginCatalogRecord["origin"]}))}>
            <option value="private">{tp(language, "private")}</option>
            <option value="local">{tp(language, "local")}</option>
            <option value="community">{tp(language, "community")}</option>
          </select>
        </label>
        <label>{tpm(language, "transport")}
          <select value={draft.transport} onChange={event => setDraft(value => ({...value, transport: event.target.value as PluginCatalogRecord["transport"]}))}>
            <option value="stdio">stdio</option>
            <option value="streamable_http">Streamable HTTP</option>
          </select>
        </label>
        <div className="maestroPluginFormActions">
          <button type="button" onClick={() => setShowAdd(false)}>{tpm(language, "cancel")}</button>
          <button type="submit" disabled={mutationPending}>{tpm(language, "save")}</button>
        </div>
      </form>}
      {mutationError && <p role="alert" className="maestroPluginError">{mutationError}</p>}
      <div className="maestroPluginsToolbar">
        <label className="maestroPluginsSearch">
          <Search size={17} aria-hidden="true"/>
          <span className="srOnly">{tp(language, "search")}</span>
          <input type="search" value={search} onChange={event => setSearch(event.target.value)}
            placeholder={tp(language, "search")} aria-label={tp(language, "search")} />
        </label>
        <button type="button" onClick={refresh} disabled={pending || gatewayStatus !== "online"}>
          <RefreshCw size={16}/>{tp(language, "refresh")}
        </button>
      </div>
      <div role="status" aria-live="polite" className="maestroPluginsStatus">
        {gatewayStatus !== "online" ? tp(language, "offline") :
          pending ? tp(language, "loading") : failed ? tp(language, "unavailable") :
          catalog?.status === "not_configured" ? tp(language, "notConfigured") :
          plugins.length === 0 ? tp(language, "empty") :
          `${plugins.length} ${tp(language, "entries")}`}
      </div>
      <div className="maestroPluginsGrid">
        {gatewayStatus === "online" && !pending && !failed && plugins.map(plugin => (
          <article className="maestroPluginCard" key={plugin.id}>
            <div className="maestroPluginCardTop">
              <div className="maestroPluginGlyph"><Plug size={21}/></div>
              <div className="maestroPluginIdentity">
                <h3>{plugin.name}</h3>
                <small>{plugin.id}</small>
              </div>
              <span className="maestroPluginOrigin">{tp(language, plugin.origin)}</span>
            </div>
            {plugin.description && <p>{plugin.description}</p>}
            <div className="maestroPluginTags">
              <span>MCP</span>
              <span>{plugin.transport === "stdio" ? "stdio" : "Streamable HTTP"}</span>
              {plugin.capabilities.map(capability => <span key={capability}>{capability}</span>)}
            </div>
            <div className="maestroPluginDisabled"><ShieldCheck size={14}/>{tp(language, "unverified")}</div>
            <button type="button" className="maestroPluginRemove" disabled={mutationPending}
              onClick={() => void removeDeclaration(plugin)} aria-label={tpm(language, "remove") + ": " + plugin.name}>
              <Trash2 size={15}/>{tpm(language, "remove")}
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}
