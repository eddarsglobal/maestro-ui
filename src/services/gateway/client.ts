import type { PluginCatalogResponse } from "../../features/plugins/PluginCatalogView";
import type {
  ChangeProposal,
  ConversationRecord,
  ConversationSummary,
  GatewayHealth,
  GatewaySession,
  MissionRequest,
  MissionResponse,
  ModelsResponse,
  ProvidersResponse,
  WorkspacePickerResult,
  WorkspaceRecord,
} from "../../types/gateway";

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

async function readJson<T>(response: Response): Promise<T> {
  const data = (await response.json()) as T & {
    message?: string;
    error?: string;
  };

  if (!response.ok) {
    const message =
      data.message ||
      data.error ||
      `Gateway returned HTTP ${response.status}`;
    throw new Error(message);
  }

  return data;
}

export async function checkGateway(
  baseUrl: string,
  timeoutMs = 1800,
): Promise<GatewayHealth> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${normalizeBaseUrl(baseUrl)}/health`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
      cache: "no-store",
    });

    return await readJson<GatewayHealth>(response);
  } finally {
    window.clearTimeout(timer);
  }
}

export async function openGatewaySession(
  baseUrl: string,
): Promise<GatewaySession> {
  const response = await fetch(`${normalizeBaseUrl(baseUrl)}/session`, {
    method: "POST",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });

  return readJson<GatewaySession>(response);
}

export async function listGatewayProviders(
  baseUrl: string,
): Promise<ProvidersResponse> {
  const response = await fetch(`${normalizeBaseUrl(baseUrl)}/providers`, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  return readJson<ProvidersResponse>(response);
}

export async function listGatewayModels(
  baseUrl: string,
): Promise<ModelsResponse> {
  const response = await fetch(`${normalizeBaseUrl(baseUrl)}/models`, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });

  return readJson<ModelsResponse>(response);
}


export type LocalModelInstallState = {
  state: "idle" | "downloading" | "installed" | "failed" | "runtime_unavailable";
  model: string | null;
  detail: string;
  progress: number | null;
  error: string | null;
};

export async function getLocalModelInstall(baseUrl: string, sessionToken: string): Promise<LocalModelInstallState> {
  const response=await fetch(`${normalizeBaseUrl(baseUrl)}/models/install`, {
    headers: { Accept: "application/json", "X-Maestro-Session": sessionToken }, cache: "no-store",
  });
  return readJson<LocalModelInstallState>(response);
}

export async function requestLocalModelInstall(baseUrl: string, sessionToken: string, model: string): Promise<LocalModelInstallState> {
  const response=await fetch(`${normalizeBaseUrl(baseUrl)}/models/install`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "X-Maestro-Session": sessionToken },
    body: JSON.stringify({ consent: true, provider: "ollama", model }),
  });
  return readJson<LocalModelInstallState>(response);
}

export type MissionLiveProgress = {
  phase: "preparing" | "generating" | "checking";
  attempt: number;
  fragments: number;
  characters: number;
};

function parseLiveProgress(value: unknown): MissionLiveProgress | null {
  if (typeof value !== "object" || value === null) return null;
  const p = value as Record<string, unknown>;
  if (p.phase !== "preparing" && p.phase !== "generating" && p.phase !== "checking") return null;
  const { attempt, fragments, characters } = p;
  if (typeof attempt !== "number" || typeof fragments !== "number" || typeof characters !== "number"
      || !Number.isSafeInteger(attempt) || !Number.isSafeInteger(fragments)
      || !Number.isSafeInteger(characters) || attempt < 0 || fragments < 0
      || characters < fragments || characters > 8_388_608) return null;
  return { phase: p.phase, attempt, fragments, characters };
}

export async function runGatewayMission(
  baseUrl: string,
  sessionToken: string,
  request: MissionRequest,
  options?: { signal?: AbortSignal; onProgress?: (progress: MissionLiveProgress | null) => void },
): Promise<MissionResponse> {
  // The native window must not keep displaying an infinite progress spinner.
  // The Gateway also applies its own Ollama transport deadlines, so the UI
  // deadline is a last-resort boundary, not a substitute for server control.
  const controller = new AbortController();
  const requestId = crypto.randomUUID().replace(/-/g, "");
  const external = options?.signal;
  let wasManualCancel = false;
  const onExternalAbort = () => { wasManualCancel = true; controller.abort(); };
  if (external?.aborted) onExternalAbort();
  external?.addEventListener("abort", onExternalAbort, { once: true });
  // Longer than the governed 300s maximum mission envelope, allowing one
  // quality retry on a slow Intel Mac. Manual cancellation stays immediate.
  // A bounded fallback remains necessary until event streaming reaches the UI.
  const timer = window.setTimeout(() => controller.abort(), 330_000);
  // Poll the existing authenticated request status. At most one observation
  // is outstanding; completion/cancellation closes it without changing POST.
  let polling = Boolean(options?.onProgress) && !controller.signal.aborted;
  let pollTimer: number | undefined;
  let pollController: AbortController | undefined;
  const stopPolling = () => {
    polling = false;
    if (pollTimer !== undefined) window.clearTimeout(pollTimer);
    pollController?.abort();
  };
  const poll = async () => {
    if (!polling || controller.signal.aborted) return;
    pollController = new AbortController();
    const timeout = window.setTimeout(() => pollController?.abort(), 1500);
    try {
      const response = await fetch(
        `${normalizeBaseUrl(baseUrl)}/mission/status?request_id=${requestId}`,
        {
          headers: { Accept: "application/json", "X-Maestro-Session": sessionToken },
          signal: pollController.signal,
          cache: "no-store",
        },
      );
      if (!polling || controller.signal.aborted) return;
      if (response.ok) {
        const status = await response.json() as { request_id?: string; state?: string; live_progress?: unknown };
        if (!polling || controller.signal.aborted || status.request_id !== requestId) return;
        options?.onProgress?.(status.state === "running" ? parseLiveProgress(status.live_progress) : null);
        if (["completed", "failed", "cancelled", "interrupted", "cancel_requested"].includes(status.state ?? "")) {
          stopPolling();
        }
      } else {
        options?.onProgress?.(null);
      }
    } catch {
      // Polling is optional and must never fail or retry the mission.
      if (polling && !controller.signal.aborted) options?.onProgress?.(null);
    } finally {
      window.clearTimeout(timeout);
      pollController = undefined;
      if (polling && !controller.signal.aborted) pollTimer = window.setTimeout(() => void poll(), 750);
    }
  };
  controller.signal.addEventListener("abort", stopPolling, { once: true });
  if (polling) pollTimer = window.setTimeout(() => void poll(), 250);
  try {
    const response = await fetch(`${normalizeBaseUrl(baseUrl)}/mission`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Maestro-Session": sessionToken,
      },
      body: JSON.stringify({ ...request, request_id: requestId }),
      cache: "no-store",
      signal: controller.signal,
    });
    return await readJson<MissionResponse>(response);
  } catch (error) {
    if (controller.signal.aborted) {
      // Cancelling fetch alone DOES NOT cancel the Gateway's model call.
      // The authenticated cancel request is independent of the aborted request.
      try {
        await fetch(`${normalizeBaseUrl(baseUrl)}/mission/cancel`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Maestro-Session": sessionToken,
          },
          body: JSON.stringify({ request_id: requestId }),
          cache: "no-store",
          signal: AbortSignal.timeout(3000),
        });
      } catch {
        // The local Gateway may have stopped. Do not promise cancellation.
      }
      if (wasManualCancel) {
        throw new Error("Demande d’annulation transmise. Vérifier l’état de la mission avant de recommencer.");
      }
      throw new Error(
        "MAESTRO : aucune réponse après 330 secondes. " +
        "La mission a dépassé son délai d'attente local. " +
        "Vérifiez que le service local fonctionne, puis réessayez.",
      );
    }
    throw error;
  } finally {
    stopPolling();
    controller.signal.removeEventListener("abort", stopPolling);
    window.clearTimeout(timer);
    external?.removeEventListener("abort", onExternalAbort);
  }
}

export async function listConversations(
  baseUrl: string,
  sessionToken: string,
  options?: {
    includeArchived?: boolean;
    query?: string;
  },
): Promise<ConversationSummary[]> {
  const params = new URLSearchParams();

  if (options?.includeArchived) {
    params.set("archived", "1");
  }

  if (options?.query?.trim()) {
    params.set("q", options.query.trim());
  }

  const suffix = params.size ? `?${params.toString()}` : "";

  const response = await fetch(
    `${normalizeBaseUrl(baseUrl)}/conversations${suffix}`,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Maestro-Session": sessionToken,
      },
      cache: "no-store",
    },
  );

  const data = await readJson<{
    conversations: ConversationSummary[];
  }>(response);

  return data.conversations;
}

export async function getConversation(
  baseUrl: string,
  sessionToken: string,
  conversationId: string,
): Promise<ConversationRecord> {
  const response = await fetch(
    `${normalizeBaseUrl(baseUrl)}/conversations/${encodeURIComponent(conversationId)}`,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Maestro-Session": sessionToken,
      },
      cache: "no-store",
    },
  );

  return readJson<ConversationRecord>(response);
}

export async function updateConversation(
  baseUrl: string,
  sessionToken: string,
  conversationId: string,
  patch: Partial<
    Pick<ConversationRecord, "title" | "pinned" | "archived">
  >,
): Promise<ConversationRecord> {
  const response = await fetch(
    `${normalizeBaseUrl(baseUrl)}/conversations/${encodeURIComponent(conversationId)}`,
    {
      method: "PATCH",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Maestro-Session": sessionToken,
      },
      body: JSON.stringify(patch),
      cache: "no-store",
    },
  );

  return readJson<ConversationRecord>(response);
}

export async function deleteConversation(
  baseUrl: string,
  sessionToken: string,
  conversationId: string,
): Promise<void> {
  const response = await fetch(
    `${normalizeBaseUrl(baseUrl)}/conversations/${encodeURIComponent(conversationId)}`,
    {
      method: "DELETE",
      headers: {
        Accept: "application/json",
        "X-Maestro-Session": sessionToken,
      },
      cache: "no-store",
    },
  );

  await readJson<{ deleted: boolean }>(response);
}


export async function listWorkspaces(
  baseUrl: string,
  sessionToken: string,
): Promise<WorkspaceRecord[]> {
  const response = await fetch(`${normalizeBaseUrl(baseUrl)}/workspaces`, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "X-Maestro-Session": sessionToken,
    },
    cache: "no-store",
  });

  const data = await readJson<{
    workspaces: WorkspaceRecord[];
  }>(response);

  return data.workspaces;
}

export async function chooseWorkspace(
  baseUrl: string,
  sessionToken: string,
  kind: "file" | "folder",
): Promise<WorkspacePickerResult> {
  const response = await fetch(
    `${normalizeBaseUrl(baseUrl)}/workspaces/choose`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Maestro-Session": sessionToken,
      },
      body: JSON.stringify({ kind }),
      cache: "no-store",
    },
  );

  return readJson<WorkspacePickerResult>(response);
}

export async function listChangeProposals(
  baseUrl: string,
  sessionToken: string,
  workspaceId?: string | null,
): Promise<ChangeProposal[]> {
  const params = new URLSearchParams();

  if (workspaceId) {
    params.set("workspace_id", workspaceId);
  }

  const suffix = params.size ? `?${params.toString()}` : "";

  const response = await fetch(
    `${normalizeBaseUrl(baseUrl)}/changes${suffix}`,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Maestro-Session": sessionToken,
      },
      cache: "no-store",
    },
  );

  const data = await readJson<{
    changes: ChangeProposal[];
  }>(response);

  return data.changes;
}

export async function getChangeProposal(
  baseUrl: string,
  sessionToken: string,
  changeId: string,
): Promise<ChangeProposal> {
  const response = await fetch(
    `${normalizeBaseUrl(baseUrl)}/changes/${encodeURIComponent(changeId)}`,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Maestro-Session": sessionToken,
      },
      cache: "no-store",
    },
  );

  return readJson<ChangeProposal>(response);
}

export async function approveChangeProposal(
  baseUrl: string,
  sessionToken: string,
  changeId: string,
  confirmDelete = false,
): Promise<ChangeProposal> {
  const response = await fetch(
    `${normalizeBaseUrl(baseUrl)}/changes/${encodeURIComponent(changeId)}/approve`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Maestro-Session": sessionToken,
      },
      body: JSON.stringify(
        confirmDelete
          ? { confirm_delete: true }
          : {},
      ),
      cache: "no-store",
    },
  );

  return readJson<ChangeProposal>(response);
}

export async function rejectChangeProposal(
  baseUrl: string,
  sessionToken: string,
  changeId: string,
  reason?: string,
): Promise<ChangeProposal> {
  const response = await fetch(
    `${normalizeBaseUrl(baseUrl)}/changes/${encodeURIComponent(changeId)}/reject`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Maestro-Session": sessionToken,
      },
      body: JSON.stringify(reason?.trim() ? { reason: reason.trim() } : {}),
      cache: "no-store",
    },
  );

  return readJson<ChangeProposal>(response);
}


export async function applyChangeProposal(
  baseUrl: string,
  sessionToken: string,
  changeId: string,
): Promise<ChangeProposal> {
  const response = await fetch(
    `${normalizeBaseUrl(baseUrl)}/changes/${encodeURIComponent(changeId)}/apply`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Maestro-Session": sessionToken,
      },
      body: JSON.stringify({}),
      cache: "no-store",
    },
  );

  return readJson<ChangeProposal>(response);
}

/** Owner-controlled read-only MCP declarations. No install, connect or execution. */
export async function listPluginCatalog(
  baseUrl: string,
  sessionToken: string,
): Promise<PluginCatalogResponse> {
  const response = await fetch(`${normalizeBaseUrl(baseUrl)}/plugins`, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "X-Maestro-Session": sessionToken,
    },
    cache: "no-store",
  });
  return readJson<PluginCatalogResponse>(response);
}

/** Registration changes declarations only; it cannot install, connect or execute plugins. */
export async function registerPluginDeclaration(
  baseUrl: string, sessionToken: string,
  record: { id: string; name: string; description: string; kind: "mcp";
    origin: "private" | "local" | "community"; transport: "stdio" | "streamable_http"; capabilities: string[] },
): Promise<{id: string; execution_enabled: false}> {
  const response = await fetch(`${normalizeBaseUrl(baseUrl)}/plugins/declarations`, {
    method: "POST", cache: "no-store",
    headers: { Accept: "application/json", "Content-Type": "application/json", "X-Maestro-Session": sessionToken },
    body: JSON.stringify(record),
  });
  return readJson<{id: string; execution_enabled: false}>(response);
}

export async function removePluginDeclaration(baseUrl: string, sessionToken: string, id: string): Promise<{removed: boolean}> {
  const response = await fetch(`${normalizeBaseUrl(baseUrl)}/plugins/declarations/${encodeURIComponent(id)}`, {
    method: "DELETE", cache: "no-store",
    headers: { Accept: "application/json", "X-Maestro-Session": sessionToken },
  });
  return readJson<{removed: boolean}>(response);
}
