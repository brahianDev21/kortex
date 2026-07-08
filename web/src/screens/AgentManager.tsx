// SPDX-License-Identifier: AGPL-3.0-or-later
//
// AgentManager (SPEC §8.4): list the workspace's per-page agent profiles, edit one (or create a new one).
// Each profile carries a role / rules / skills / context block composed into the agent's system prompt,
// an allowedTools allowlist (least-privilege, §11.2), a model override, and a temperature override. The
// catalogue of tool checkboxes comes from GET /agents/tools so the dashboard and the orchestrator can
// never drift apart on what an agent might call. Master profiles are visible + editable but cannot be
// deleted — the server enforces that and we surface the 409 inline.
import { useMemo, useState } from "react";
import { useCreateAgent, useAgents, useAgentTools, useDeleteAgent, useUpdateAgent } from "../lib/queries";
import { type AgentProfile, type AgentProfileEditableFields, type AgentTool } from "../lib/api";
import { Button, Spinner, Tag, TextInput } from "../ui";

export function AgentManager(): JSX.Element {
  const agentsQ = useAgents();
  const toolsQ = useAgentTools();
  const create = useCreateAgent();
  const update = useUpdateAgent();
  const remove = useDeleteAgent();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const agents = agentsQ.data ?? [];
  const tools = toolsQ.data ?? [];
  const selected = useMemo(
    () => agents.find((a) => a.id === selectedId) ?? null,
    [agents, selectedId]
  );

  function clearError(): void {
    setError(null);
  }

  async function handleCreate(): Promise<void> {
    clearError();
    try {
      const created = await create.mutateAsync({ name: "Untitled agent" });
      setSelectedId(created.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t create the agent.");
    }
  }

  async function handleSave(id: string, patch: AgentProfileEditableFields): Promise<void> {
    clearError();
    try {
      await update.mutateAsync({ id, patch });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t save the agent.");
    }
  }

  async function handleDelete(id: string): Promise<void> {
    clearError();
    try {
      await remove.mutateAsync(id);
      if (selectedId === id) setSelectedId(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t delete the agent.");
    }
  }

  const mutating =
    create.isPending || update.isPending || remove.isPending;

  return (
    <div className="mx-auto grid max-w-5xl gap-6 px-6 py-8 lg:grid-cols-[260px_1fr]">
      <header className="lg:col-span-2">
        <h1 className="font-display text-2xl font-semibold tracking-tight">Agents</h1>
        <p className="mt-2 text-sm text-muted">
          Per-page profiles that own a slice of the workspace. Least-privilege tool grants,
          composable role/rules/context blocks.
        </p>
      </header>

      <aside className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="font-mono text-xs uppercase tracking-widest text-faint">Profiles</h2>
          <Button onClick={() => void handleCreate()} disabled={mutating}>
            New
          </Button>
        </div>
        {agentsQ.isLoading ? (
          <Spinner label="Loading agents…" />
        ) : agents.length === 0 ? (
          <p className="text-sm text-faint">No agents yet. Create one to give a page its own agent.</p>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
            {agents.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  onClick={() => {
                    clearError();
                    setSelectedId(a.id);
                  }}
                  className={
                    "flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm " +
                    (a.id === selectedId
                      ? "bg-surface-2 text-text"
                      : "text-muted hover:bg-surface-2/60 hover:text-text")
                  }
                >
                  <span className="truncate">{a.name}</span>
                  {a.isMaster && <Tag>master</Tag>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <section>
        {error && (
          <p className="mb-3 rounded border border-accent bg-surface px-3 py-2 text-xs text-accent" role="alert">
            {error}
          </p>
        )}
        {!selected ? (
          <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-faint">
            Pick a profile to edit, or create a new one.
          </div>
        ) : (
          <AgentEditor
            key={selected.id}
            agent={selected}
            tools={tools}
            saving={update.isPending && update.variables?.id === selected.id}
            onSave={(patch) => void handleSave(selected.id, patch)}
            onDelete={() => void handleDelete(selected.id)}
          />
        )}
      </section>
    </div>
  );
}

// --- Editor ---------------------------------------------------------------

interface EditorProps {
  agent: AgentProfile;
  tools: AgentTool[];
  saving: boolean;
  onSave: (patch: AgentProfileEditableFields) => void;
  onDelete: () => void;
}

function AgentEditor({ agent, tools, saving, onSave, onDelete }: EditorProps): JSX.Element {
  const [name, setName] = useState(agent.name);
  const [role, setRole] = useState(agent.role ?? "");
  const [rules, setRules] = useState(agent.rules ?? "");
  const [skills, setSkills] = useState((agent.skills ?? []).join(", "));
  const [context, setContext] = useState(agent.context ?? "");
  const [model, setModel] = useState(agent.model ?? "");
  const [temperature, setTemperature] = useState<string>(
    agent.temperature == null ? "" : String(agent.temperature)
  );
  const [allowedTools, setAllowedTools] = useState<Set<string>>(new Set(agent.allowedTools));

  // A pristine snapshot of the loaded values — used to compute dirty and to recover after a successful
  // save (we re-baseline so the form returns to its idle state).
  const baseline = fingerprint(agent);

  const draft = {
    name,
    role,
    rules,
    skills,
    context,
    model,
    temperature,
    allowedTools: Array.from(allowedTools).sort(),
  };
  const dirty = baseline !== fingerprint(draft);

  function toggleTool(name: string): void {
    setAllowedTools((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  function handleSubmit(e: React.FormEvent): void {
    e.preventDefault();
    if (!dirty) return;
    const temperatureValue = parseTemperature(temperature);
    onSave({
      name: name.trim(),
      role: role.trim() ? role.trim() : null,
      rules: rules.trim() ? rules.trim() : null,
      skills: splitList(skills),
      context: context.trim() ? context.trim() : null,
      model: model.trim() ? model.trim() : null,
      temperature: temperatureValue,
      allowedTools: Array.from(allowedTools),
    });
  }

  return (
    <form onSubmit={handleSubmit} className="themed space-y-4 rounded-lg border border-border bg-surface p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="font-display text-lg font-semibold tracking-tight">{agent.name}</h2>
          {agent.isMaster && <Tag>master</Tag>}
        </div>
        <button
          type="button"
          onClick={onDelete}
          disabled={agent.isMaster}
          title={agent.isMaster ? "The master profile can’t be deleted." : "Delete this profile"}
          className="rounded border border-border px-2.5 py-1 text-xs text-muted hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Delete
        </button>
      </div>

      <Field label="Name">
        <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Finance tracker" />
      </Field>

      <Field label="Role" hint="One-line label, e.g. ‘Finance tracker’. Composed into the system prompt.">
        <TextInput
          value={role}
          onChange={(e) => setRole(e.target.value)}
          placeholder="Finance tracker"
        />
      </Field>

      <Field label="Rules" hint="Hard rules the agent must follow. Plain text, line breaks kept.">
        <Textarea value={rules} onChange={setRules} rows={4} placeholder={"Never invent numbers.\nAlways cite the row id when editing tables."} />
      </Field>

      <Field
        label="Skills"
        hint="Comma-separated list. Advertised to the model so it knows which capabilities to lean on."
      >
        <TextInput
          value={skills}
          onChange={(e) => setSkills(e.target.value)}
          placeholder="budgeting, csv-cleanup"
        />
      </Field>

      <Field label="Context" hint="Free-form context appended to the system prompt after the rules.">
        <Textarea value={context} onChange={setContext} rows={4} placeholder="This page tracks the household budget…" />
      </Field>

      <Field
        label="Allowed tools"
        hint="Least privilege — only the ticked tools are advertised to the model and accepted at call time."
      >
        {tools.length === 0 ? (
          <Spinner label="Loading catalogue…" />
        ) : (
          <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
            {tools.map((t) => {
              const checked = allowedTools.has(t.name);
              return (
                <li key={t.name} className="flex items-start gap-2 rounded border border-border bg-surface-2 px-2.5 py-2">
                  <input
                    id={`tool-${t.name}`}
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleTool(t.name)}
                    className="mt-1 accent-[var(--color-accent)]"
                  />
                  <label htmlFor={`tool-${t.name}`} className="min-w-0 cursor-pointer text-xs">
                    <span className="font-mono text-text">{t.name}</span>
                    {t.destructive && <Tag>destructive</Tag>}
                    <p className="mt-0.5 text-faint">{t.description}</p>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </Field>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Model" hint="OpenRouter id. Empty = workspace default.">
          <TextInput
            mono
            spellCheck={false}
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="anthropic/claude-sonnet-5"
          />
        </Field>
        <Field label="Temperature" hint="0 – 2. Empty = gateway default.">
          <TextInput
            mono
            inputMode="decimal"
            value={temperature}
            onChange={(e) => setTemperature(e.target.value)}
            placeholder="0.2"
          />
        </Field>
      </div>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={!dirty || saving || !name.trim()}>
          {saving ? "Saving…" : "Save"}
        </Button>
        {dirty && (
          <button
            type="button"
            onClick={() => {
              setName(agent.name);
              setRole(agent.role ?? "");
              setRules(agent.rules ?? "");
              setSkills((agent.skills ?? []).join(", "));
              setContext(agent.context ?? "");
              setModel(agent.model ?? "");
              setTemperature(agent.temperature == null ? "" : String(agent.temperature));
              setAllowedTools(new Set(agent.allowedTools));
            }}
            className="text-xs text-faint hover:text-muted"
          >
            Reset
          </button>
        )}
        <span className="ml-auto font-mono text-[0.7rem] text-faint">id {agent.id}</span>
      </div>
    </form>
  );
}

// --- Tiny shared bits -----------------------------------------------------

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <label className="block">
      <span className="font-mono text-xs uppercase tracking-widest text-faint">{label}</span>
      <div className="mt-1.5">{children}</div>
      {hint && <p className="mt-1 text-xs text-faint">{hint}</p>}
    </label>
  );
}

function Textarea({
  value,
  onChange,
  rows,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  rows: number;
  placeholder?: string;
}): JSX.Element {
  return (
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      rows={rows}
      placeholder={placeholder}
      className="w-full rounded border border-border bg-surface px-3 py-2 text-sm text-text placeholder:text-faint focus:border-ring"
    />
  );
}

function splitList(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseTemperature(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return 0;
  return n;
}

/** String fingerprint of the editable form. Used for the dirty flag. */
type FingerprintInput =
  | {
      name: string;
      role: string;
      rules: string;
      skills: string;
      context: string;
      model: string;
      temperature: string;
      allowedTools: string[];
    }
  | AgentProfile;

/** Stable JSON fingerprint of the editable form OR an AgentProfile, normalized the same way either way.
 *  Used to compute the dirty flag — same shape in == same shape out. */
function fingerprint(value: FingerprintInput): string {
  const isProfile = (v: FingerprintInput): v is AgentProfile => "isMaster" in v;
  if (isProfile(value)) {
    return JSON.stringify({
      name: value.name,
      role: value.role ?? "",
      rules: value.rules ?? "",
      skills: (value.skills ?? []).slice().sort().join("|"),
      context: value.context ?? "",
      model: value.model ?? "",
      temperature: value.temperature == null ? "" : String(value.temperature),
      allowedTools: value.allowedTools.slice().sort(),
    });
  }
  return JSON.stringify({
    name: value.name.trim(),
    role: value.role.trim(),
    rules: value.rules.trim(),
    skills: splitList(value.skills).join("|"),
    context: value.context.trim(),
    model: value.model.trim(),
    temperature: value.temperature.trim(),
    allowedTools: value.allowedTools,
  });
}