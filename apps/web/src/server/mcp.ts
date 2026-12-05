import type { Subject, Values } from '@credalent/audit';
import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { annotateSpan, log, withSpan, type ListedValue } from '@credalent/observability';
import {
  ForbiddenError,
  WorkspacePausedError,
  type Action,
  type JobResource,
  type MyWorkspace,
  type WorkspaceContext,
} from '@credalent/workspaces';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z as zod, type z } from 'zod';
import { firstRun, firstRunText, type FirstRun } from '@/features/mcp/domain/firstRun';
import { clientOf, type McpClient } from '@/features/mcp/domain/tools';
import { env } from './env';
import { getOAuth, oauthServer } from './oauth';
import { getAudit } from './operator';
import { windowLimiter } from './rateLimit';
import { getWorkspaces } from './workspace';

// The MCP server's bearer-token workspace guard (AIV-P1-226, ADR-021 point 4): the counterpart of `workspaceAction` for
// ChatGPT and Claude. The token names the user and the grant; the workspace is that user's active one, held
// server-side; every `mcpTool` call is authorised exactly as the app's actions are, in the workspace's scoped
// transaction, once the first run allows it (AIV-P1-245). An `mcpSessionTool` (the member's own workspaces, AIV-P1-229)
// opens none: it is keyed on the token's user only.

type ToolName = ListedValue<'credalent.mcp.tool'>;
/** The token's user and grant, never ids from the chat; `workspaceChosen` once they said which workspace on it. */
type Caller = { userId: string; grantId: string; workspaceChosen: boolean; client: McpClient };
type ToolConfig = {
  description: string;
  inputSchema: z.ZodObject;
  outputSchema: z.ZodObject;
  annotations: ToolAnnotations;
  /** Host-specific descriptor fields, such as ChatGPT's `openai/fileParams` (AIV-P1-232). */
  _meta?: Record<string, unknown>;
};

// A class with a private member, so the endpoint takes only tools built by `mcpTool` or `mcpSessionTool`, never a
// hand-made object.
class Tool {
  readonly name: ToolName;
  readonly config: Omit<ToolConfig, 'description'>;
  readonly #call: (caller: Caller, args: unknown) => Promise<CallToolResult>;
  constructor(
    name: ToolName,
    config: Omit<ToolConfig, 'description'>,
    call: (caller: Caller, args: unknown) => Promise<CallToolResult>,
  ) {
    this.name = name;
    this.config = config;
    this.#call = call;
  }
  call(caller: Caller, args: unknown): Promise<CallToolResult> {
    return this.#call(caller, args);
  }
}

// 60 tool calls a minute per user; windowLimiter's shortcut applies: per replica, so N replicas allow N times as many.
const allowCall = windowLimiter(60, 60_000);

const toolError = (sentence: string): CallToolResult => ({
  content: [{ type: 'text', text: sentence }],
  isError: true,
});

const refusal = async (
  key:
    | 'access.forbidden'
    | 'mcp.rateLimited'
    | 'mcp.failed'
    | 'mcp.connectorOff'
    | 'mcp.firstRun.paused'
    | 'mcp.confirm.unconfirmed'
    | McpRefusal['key'],
  values?: Record<string, string>,
): Promise<CallToolResult> =>
  // The keys' own placeholders, from `McpRefusal`'s values: the translator's types cannot follow a key union here.
  toolError((await getTranslations(defaultLocale, defaultTimeZone))(key, values as never));

/** The public origin links in the chat start with; the endpoint answers 404 without one (`mcpEndpoint`). */
export const mcpOrigin = () => oauthServer()?.issuer ?? '';

/**
 * Thrown before a workspace tool runs when the first run stops it (AIV-P1-245): no workspace, several and none chosen on
 * this grant, or one not open. Carries the member's own memberships only, for the sentence.
 */
export class FirstRunStop extends Error {
  readonly why: Exclude<FirstRun, 'run'>;
  readonly activeId: string | null;
  readonly mine: readonly MyWorkspace[];
  constructor(why: Exclude<FirstRun, 'run'>, activeId: string | null = null, mine: readonly MyWorkspace[] = []) {
    super(why);
    this.why = why;
    this.activeId = activeId;
    this.mine = mine;
  }
}

// ADR-021 point 2: while a workspace admin has not turned ChatGPT and Claude on, every workspace tool refuses. The
// session tools (`whoami`, `list_workspaces`, `switch_workspace`) open no workspace, so they never meet the check: they
// answer only about the member's own memberships, so the member can see where it is on and move there.

/** Thrown inside the workspace's transaction when the connector is off there; carries the workspace's name only. */
class ConnectorOff extends Error {
  readonly workspace: string;
  constructor(workspace: string) {
    super('connector off');
    this.workspace = workspace;
  }
}

/** A write tool's confirm call whose preview is not this member's, for this tool and input, unused and unexpired. */
class Unconfirmed extends Error {}

/**
 * Input a tool refuses, or a state that stops it, for a fixed sentence that says what to change (AIV-P1-230): never the
 * input's value. `values` fill the sentence: a candidate's display name, a time or a link into Credalent, never contact
 * details (ADR-021 point 1). Thrown inside the workspace's transaction, it rolls back everything the call wrote.
 */
export class McpRefusal extends Error {
  readonly key: Extract<Parameters<Awaited<ReturnType<typeof getTranslations>>>[0], `mcp.${string}`>;
  readonly values: Record<string, string> | undefined;
  constructor(key: McpRefusal['key'], values?: Record<string, string>) {
    super(key);
    this.key = key;
    this.values = values;
  }
}

/**
 * One tool call: rate limit, input, `run`, and the result as structured content plus text, its `summary` when it has
 * one (what a host that shows text only shows), else the JSON. Refusals are fixed sentences, never record detail.
 */
function toolCall<I extends z.ZodObject>(
  name: ToolName,
  input: I,
  run: (caller: Caller, input: z.output<I>) => Promise<Record<string, unknown>>,
): (caller: Caller, args: unknown) => Promise<CallToolResult> {
  // Tool name, client, outcome and the workspace id only on the span (its duration is the latency); never the arguments
  // or the result (AGENTS.md 1.2).
  return (caller, args) =>
    withSpan(`mcp tool ${name}`, async () => {
      let outcome: ListedValue<'credalent.mcp.outcome'> = 'error';
      annotateSpan({ 'credalent.mcp.tool': name, 'credalent.mcp.client': caller.client });
      try {
        if (!allowCall(caller.userId, Date.now())) {
          outcome = 'rate_limited';
          return await refusal('mcp.rateLimited');
        }
        // The SDK has parsed `args` with this schema already (invalid input never reaches here, so it is neither counted
        // nor traced); parsed again so the handler gets typed input. Input schemas therefore carry no transforms.
        const result = await run(caller, input.parse(args));
        outcome = 'ok';
        const text = typeof result.summary === 'string' ? result.summary : JSON.stringify(result);
        return { content: [{ type: 'text', text }], structuredContent: result };
      } catch (error) {
        if (error instanceof FirstRunStop) {
          outcome = error.why;
          const t = await getTranslations(defaultLocale, defaultTimeZone);
          return toolError(firstRunText(t, mcpOrigin(), error.why, error.activeId, error.mine));
        }
        // A suspended workspace keeps its reads; `authorize` refuses its writes (AIV-P2-037).
        if (error instanceof WorkspacePausedError) {
          outcome = 'paused';
          return await refusal('mcp.firstRun.paused');
        }
        if (error instanceof Unconfirmed) {
          outcome = 'unconfirmed';
          return await refusal('mcp.confirm.unconfirmed');
        }
        if (error instanceof McpRefusal) {
          outcome = 'invalid';
          return await refusal(error.key, error.values);
        }
        if (error instanceof ConnectorOff) {
          outcome = 'connector_off';
          return await refusal('mcp.connectorOff', { workspace: error.workspace });
        }
        if (error instanceof ForbiddenError) {
          outcome = 'forbidden';
          return await refusal('access.forbidden');
        }
        // The SDK would send the error's message to the chat, and a stack starts with it: the type alone is logged, and
        // the chat gets a fixed sentence.
        log.error({ area: 'mcp', 'error.type': error instanceof Error ? error.name : 'unknown' }, 'mcp tool failed');
        return await refusal('mcp.failed');
      } finally {
        annotateSpan({ 'credalent.mcp.outcome': outcome });
      }
    });
}

/**
 * Declares an MCP tool with its policy, as `workspaceAction` declares a server action: validate the input, stop on the
 * first run (AIV-P1-245: no workspace, several and none chosen on this grant, or one not open), open the caller's
 * active workspace, refuse when ChatGPT and Claude are off there (AIV-P1-227), `authorize(action, resource)`,
 * run `handler`, and return only what `output` names. A refusal is the tool error "You do not have access to this. Ask your workspace admin." with no record detail. For a
 * job-scoped tool `resource` loads the job of the stored record through `ctx.tx`, never from the input. A tool answers
 * within 10 s (Claude's limit): longer work is started and returns its status.
 */
// ADR-021 point 5: a tool that returns candidate data names what it returned in `audit`, and the call is audited
// `connector.tool_called` with the tool, the client and those opaque ids, as the last statement before commit
// (AIV-P1-233). A write tool records the client and the tool on its own change's entry instead (`job.created`, AIV-P1-230),
// or, when that change is made later, on a `connector.tool_called` entry of its own (`add_cvs_from_chat`, AIV-P1-232).
export function mcpTool<I extends z.ZodObject, O extends z.ZodObject>(
  action: Action,
  handler: (ctx: WorkspaceContext, input: z.output<I>, client: McpClient) => Promise<z.input<O>>,
  options: {
    name: ToolName;
    input: I;
    output: O;
    annotations: ToolAnnotations;
    meta?: Record<string, unknown>;
    resource?: (ctx: WorkspaceContext, input: z.output<I>) => Promise<JobResource>;
    /** What a result with candidate data is about: opaque ids and counts only, never a name or a score (AGENTS.md 1.2). */
    audit?: (input: z.output<I>, result: z.output<O>) => { subject: Subject; after?: Values };
  },
): Tool {
  const { name, input, output, annotations, meta, resource, audit } = options;
  const call = toolCall(name, input, async ({ userId, workspaceChosen, client }, parsed) => {
    // The workspace is the user's active one, never one from the input (input schemas are strict, AIV-P1-245).
    const workspaceId = await getWorkspaces().activeWorkspace(userId);
    // shortcut: lists every membership on every call (one short transaction each), for the count and the active one's
    // status; read the status from `ctx.status` and list only while not chosen if members come to hold many workspaces.
    const mine = await getWorkspaces().listMyWorkspaces(userId);
    // SAFETY: see "Scenario: A user with no workspace is sent to create one" and "Several workspaces are asked about
    // once per grant" in mcp.test.ts (AIV-P1-245).
    const why = firstRun(workspaceId, mine, workspaceChosen);
    // `run` always has an active workspace (firstRun); `!workspaceId` only narrows the type.
    if (why !== 'run' || !workspaceId) throw new FirstRunStop(why === 'run' ? 'no_workspace' : why, workspaceId, mine);
    annotateSpan({ 'workspace.id': workspaceId });
    return getWorkspaces().withWorkspace({ userId }, workspaceId, async (ctx) => {
      // SAFETY: see "Scenario: A new workspace starts with the connector off" in mcp.test.ts (AIV-P1-227).
      if (!(await getWorkspaces().getSettings(ctx)).connectorEnabled)
        throw new ConnectorOff((await getWorkspaces().getWorkspace(ctx))?.name ?? '');
      await getWorkspaces().authorize(ctx, action, await resource?.(ctx, parsed));
      const result = output.parse(await handler(ctx, parsed, client));
      if (audit) {
        const { subject, after } = audit(parsed, result);
        // SAFETY: see "The call is audited, last" in mcp.test.ts: a failed entry fails the call, which returns nothing.
        await getAudit().record(
          { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } },
          { action: 'connector.tool_called', subject, after: { ...after, tool: name, client } },
        );
      }
      return result;
    });
  });
  return new Tool(name, { inputSchema: input, outputSchema: output, annotations, ...(meta && { _meta: meta }) }, call);
}

/**
 * Declares a write tool (AIV-P1-230, ADR-021 point 3): `mcpTool`'s policy, then preview-then-confirm. Called without
 * `confirmationId`, `preview` validates and changes nothing; the result adds "Nothing changes until you confirm." and a
 * confirmationId recorded for this member, tool and input, valid 10 minutes. Called again with the same input and that
 * id, `apply` makes the change once, the id used in the change's transaction; any other id, or other input, is refused
 * with "This preview has expired or changed. Ask me to prepare it again." and nothing changes. A host's own confirm
 * prompt is an extra, not the control. `output` names `confirmationId` (optional) for the preview's result.
 */
export function mcpWriteTool<I extends z.ZodObject, O extends z.ZodObject>(
  action: Action,
  steps: {
    preview: (
      ctx: WorkspaceContext,
      input: z.output<I>,
      client: McpClient,
    ) => Promise<z.input<O> & { summary: string }>;
    apply: (ctx: WorkspaceContext, input: z.output<I>, client: McpClient) => Promise<z.input<O>>;
  },
  options: {
    name: ToolName;
    input: I;
    output: O;
    annotations: ToolAnnotations;
    meta?: Record<string, unknown>;
    /**
     * What the confirmation is bound to, when not the whole input: the parts a host keeps the same between calls, and
     * the stored state the preview showed (an interview's time, a clash), read again on the confirm, so a change in
     * Credalent meanwhile makes the confirm "expired or changed" and nothing happens (AIV-P1-236, AIV-P1-248).
     */
    confirms?: (input: z.output<I>, ctx: WorkspaceContext) => unknown;
    /** The line the preview ends with, when "Nothing changes" undersells it: an email is what waits (AIV-P1-248). */
    confirmLine?: 'mcp.confirm.nothingSent';
    /** As `mcpTool`'s: the stored record's job, for a job-scoped write (AIV-P1-232). */
    resource?: (ctx: WorkspaceContext, input: z.output<I>) => Promise<JobResource>;
  },
): Tool {
  const {
    confirms = (parsed: z.output<I>) => parsed,
    confirmLine = 'mcp.confirm.nothingChanges',
    resource,
    ...rest
  } = options;
  const input = options.input.extend({ confirmationId: zod.uuid().optional() });
  return mcpTool(
    action,
    async (ctx, args, client) => {
      // The generic `extend` loses the field's type; the schema above makes it an optional uuid.
      const { confirmationId, ...fields } = args as { confirmationId?: string };
      const parsed = fields as z.output<I>;
      if (!confirmationId) {
        const shown = await steps.preview(ctx, parsed, client);
        const t = await getTranslations(defaultLocale, defaultTimeZone);
        return {
          ...shown,
          summary: `${shown.summary}\n${t(confirmLine)}`,
          confirmationId: await getWorkspaces().prepareConfirmation(ctx, options.name, await confirms(parsed, ctx)),
        };
      }
      // SAFETY: see "A confirmation that does not match changes nothing" in features/mcp/services/createJobDraft.test.ts.
      if (!(await getWorkspaces().useConfirmation(ctx, confirmationId, options.name, await confirms(parsed, ctx))))
        throw new Unconfirmed();
      return steps.apply(ctx, parsed, client);
    },
    // The stored job is read from the tool's own fields; `confirmationId` plays no part in it.
    { ...rest, input, ...(resource && { resource: (ctx, args) => resource(ctx, args as z.output<I>) }) },
  );
}

/**
 * Declares an MCP tool about the member's own memberships, which opens no workspace (as the app's workspace switcher,
 * a `sessionEntry`): `handler` gets the token's user and grant only, never ids from the chat, and reads through a
 * contract keyed on the user that re-checks membership. The first run does not stop it: it is how the member sees and
 * answers it. No workspace transaction is held while it opens its own, and no workspace's
 * connector switch applies (ADR-021 point 2). Input, rate limit, tracing and refusals are `mcpTool`'s.
 */
export function mcpSessionTool<I extends z.ZodObject, O extends z.ZodObject>(
  handler: (caller: Pick<Caller, 'userId' | 'grantId'>, input: z.output<I>) => Promise<z.input<O>>,
  // Only these: a session tool skips the connector switch and `authorize`, so a new one needs a deliberate change here.
  options: {
    name: Extract<ToolName, 'whoami' | 'list_workspaces' | 'switch_workspace'>;
    input: I;
    output: O;
    annotations: ToolAnnotations;
  },
): Tool {
  const { name, input, output, annotations } = options;
  const call = toolCall(name, input, async (caller, parsed) => output.parse(await handler(caller, parsed)));
  return new Tool(name, { inputSchema: input, outputSchema: output, annotations }, call);
}

/** The MCP Apps resource type (SEP-1865): an HTML document a host renders in a sandboxed frame. */
const MCP_APP = 'text/html;profile=mcp-app';

/**
 * A widget's `ui://` resource (AIV-P1-238): one self-contained document, the same for every caller, holding no data
 * and no token; the host feeds it the linked tool's structured content. Read behind the same bearer-token guard.
 */
export type UiResource = { name: string; uri: string; html: string };

/**
 * The MCP endpoint over Streamable HTTP, stateless (any replica answers): a missing, expired, revoked or other-audience
 * bearer token is 401 with the resource's metadata URL (RFC 9728), which starts the host's OAuth flow.
 */
export function mcpEndpoint(
  tools: readonly Tool[],
  widgets: readonly UiResource[] = [],
): (request: Request) => Promise<Response> {
  return async (request) => {
    const server = oauthServer();
    if (!server) return Response.json({ error: 'not_found' }, { status: 404 });
    const token = /^Bearer ([\w.~+/-]+=*)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
    // SAFETY: the token must have been issued for this resource (its audience); findAccessToken refuses any other.
    const grant = token ? await getOAuth().findAccessToken(token, server.resource) : null;
    if (!grant) {
      const metadata = `resource_metadata="${server.issuer}/.well-known/oauth-protected-resource/api/mcp"`;
      // RFC 6750 3.1: a presented token that is refused says so, so the client signs in again rather than retrying it.
      const challenge = token ? `Bearer error="invalid_token", ${metadata}` : `Bearer ${metadata}`;
      return new Response(null, {
        status: 401,
        headers: { 'WWW-Authenticate': challenge, 'Cache-Control': 'no-store' },
      });
    }
    const caller: Caller = {
      userId: grant.userId,
      grantId: grant.grantId,
      workspaceChosen: grant.workspaceChosen,
      client: clientOf(grant.clientId),
    };
    const t = await getTranslations(defaultLocale, defaultTimeZone);
    // So hosts show the connector's name and icon before a directory listing exists (AIV-P1-242). Without tool titles
    // and these instructions, hosts show tool ids (`list_jobs`) and fill gaps with invented examples (AIV-P1-262).
    const mcp = new McpServer(
      {
        name: 'credalent',
        title: 'Credalent',
        version: env().COMMIT_SHA,
        websiteUrl: server.issuer,
        icons: [{ src: `${server.issuer}/brand/credalent-mark.png`, mimeType: 'image/png', sizes: ['512x512'] }],
      },
      { instructions: t('mcp.instructions') },
    );
    for (const tool of tools)
      mcp.registerTool(
        tool.name,
        { ...tool.config, title: t(`mcp.titles.${tool.name}`), description: t(`mcp.tools.${tool.name}`) },
        (args) => tool.call(caller, args),
      );
    for (const { name, uri, html } of widgets)
      mcp.registerResource(name, uri, { mimeType: MCP_APP }, async () => ({
        contents: [{ uri, mimeType: MCP_APP, text: html, _meta: { ui: { prefersBorder: true } } }],
      }));
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await mcp.connect(transport);
    return transport.handleRequest(request);
  };
}
