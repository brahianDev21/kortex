// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The `taskDatabase` custom block — an in-page view over the global to-do store (`/tasks`). One page can
// embed a task database with a `dbType` (default "general"); tasks created from it inherit that type, so
// a future project page's database (a different `dbType`) stays independently filterable. The block
// renders a calendar (daily / weekly / monthly) over tasks of its `dbType`, plus overdue + undated lists.
//
// Like `pageLink`, this is a `content: "none"` interactive block: BlockNote instantiates it itself, so the
// current page id reaches it through a ref, not props. All chrome sits inside `contentEditable={false}` so
// ProseMirror never tries to edit it; the add/edit form is a modal portaled to <body> to keep text inputs
// out of the editor's contentEditable tree (where focus is fragile).
import { useMemo, useState, type MutableRefObject } from "react";
import { createPortal } from "react-dom";
import { createReactBlockSpec } from "@blocknote/react";
import { useTasks, useCreateTask, useUpdateTask, useDeleteTask } from "../lib/queries";
import type { Task, TaskInput } from "../lib/api";
import { Button } from "../ui";

/** Context the block needs but can't receive as a prop (BlockNote owns its lifecycle). */
export interface TaskDbContext {
  pageId: string;
}

type ViewKind = "daily" | "weekly" | "monthly";

// --- UTC calendar-date helpers -------------------------------------------------------------------
// Due dates are date-only values; we pin everything to UTC so a task never drifts a day across time
// zones. A "day key" is the YYYY-MM-DD in UTC, used both to bucket tasks into cells and to build cells.

function utcDayKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(
    d.getUTCDate()
  ).padStart(2, "0")}`;
}
function utcMidnight(y: number, m: number, d: number): Date {
  return new Date(Date.UTC(y, m, d, 0, 0, 0, 0));
}
function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * 86400000);
}
function startOfUTCDay(d: Date): Date {
  return utcMidnight(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}
function endOfUTCDay(d: Date): Date {
  return new Date(startOfUTCDay(d).getTime() + 86400000 - 1);
}
/** Monday-based start of the week containing `d` (UTC). */
function startOfUTCWeek(d: Date): Date {
  const day = startOfUTCDay(d);
  const dow = (day.getUTCDay() + 6) % 7; // 0 = Monday
  return addDays(day, -dow);
}
function todayUTC(): Date {
  return startOfUTCDay(new Date());
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
/** Safe lookups (array indexing is `T | undefined` under noUncheckedIndexedAccess). */
const monthName = (i: number): string => MONTHS[i] ?? "";
const weekdayIndex = (d: Date): number => (d.getUTCDay() + 6) % 7; // 0 = Monday
const weekdayName = (d: Date): string => WEEKDAYS[weekdayIndex(d)] ?? "";

/** The from/to window a view+anchor asks the API for (inclusive), plus the grid start it renders from. */
function viewRange(view: ViewKind, anchor: Date): { from: Date; to: Date } {
  if (view === "daily") return { from: startOfUTCDay(anchor), to: endOfUTCDay(anchor) };
  if (view === "weekly") {
    const from = startOfUTCWeek(anchor);
    return { from, to: new Date(addDays(from, 7).getTime() - 1) };
  }
  // monthly: render a 6×7 grid starting on the Monday on/before the 1st.
  const first = utcMidnight(anchor.getUTCFullYear(), anchor.getUTCMonth(), 1);
  const from = startOfUTCWeek(first);
  return { from, to: new Date(addDays(from, 42).getTime() - 1) };
}

function toDateInputValue(iso: string | null): string {
  return iso ? utcDayKey(new Date(iso)) : "";
}
/** A YYYY-MM-DD date-input value → a UTC-midnight ISO string (or null for empty). */
function fromDateInputValue(value: string): string | null {
  if (!value) return null;
  const [y, m, d] = value.split("-").map((n) => Number.parseInt(n, 10));
  if (!y || !m || !d) return null;
  return utcMidnight(y, m - 1, d).toISOString();
}

// --- The block spec ------------------------------------------------------------------------------

/**
 * Build the `taskDatabase` block spec. `createReactBlockSpec` returns a factory in @blocknote/react 0.51,
 * so the schema entry is `taskDatabase: createTaskDatabaseSpec(ctxRef)()`.
 */
export function createTaskDatabaseSpec(ctxRef: MutableRefObject<TaskDbContext>) {
  return createReactBlockSpec(
    {
      type: "taskDatabase",
      content: "none",
      propSchema: {
        dbType: { default: "general" },
      },
    },
    {
      render: (props) => (
        <TaskDatabaseView dbType={props.block.props.dbType || "general"} ctxRef={ctxRef} />
      ),
    }
  );
}

// --- The view ------------------------------------------------------------------------------------

export function TaskDatabaseView({
  dbType,
  ctxRef,
}: {
  dbType: string;
  ctxRef: MutableRefObject<TaskDbContext>;
}): JSX.Element {
  const [view, setView] = useState<ViewKind>("monthly");
  const [anchor, setAnchor] = useState<Date>(() => todayUTC());
  const [editing, setEditing] = useState<Task | "new" | null>(null);
  const [prefillDate, setPrefillDate] = useState<string | null>(null);

  const { from, to } = useMemo(() => viewRange(view, anchor), [view, anchor]);

  // Tasks inside the visible window (plus undated ones), and everything strictly before the window so we
  // can surface an "Overdue" list without duplicating anything already shown in a cell.
  const inRange = useTasks({
    type: dbType,
    from: from.toISOString(),
    to: to.toISOString(),
    includeUndated: true,
  });
  const before = useTasks({ type: dbType, to: new Date(from.getTime() - 1).toISOString() });

  const create = useCreateTask();
  const update = useUpdateTask();
  const remove = useDeleteTask();

  const tasks = inRange.data ?? [];
  const dated = tasks.filter((t) => t.dueDate);
  const undated = tasks.filter((t) => !t.dueDate);
  const overdue = (before.data ?? []).filter((t) => !t.completed);

  // Bucket dated tasks by their UTC day key for O(1) cell lookup.
  const byDay = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const t of dated) {
      const key = utcDayKey(new Date(t.dueDate!));
      const bucket = map.get(key);
      if (bucket) bucket.push(t);
      else map.set(key, [t]);
    }
    return map;
  }, [dated]);

  const shift = (dir: -1 | 1) => {
    if (view === "daily") setAnchor((a) => addDays(a, dir));
    else if (view === "weekly") setAnchor((a) => addDays(a, dir * 7));
    else setAnchor((a) => utcMidnight(a.getUTCFullYear(), a.getUTCMonth() + dir, 1));
  };

  const toggleDone = (t: Task) => update.mutate({ id: t.id, patch: { completed: !t.completed } });

  const openNew = (date?: string) => {
    setPrefillDate(date ?? null);
    setEditing("new");
  };

  const saveTask = (input: TaskInput) => {
    if (editing === "new") {
      create.mutate(
        { ...input, type: dbType, sourcePageId: ctxRef.current.pageId },
        { onSuccess: () => setEditing(null) }
      );
    } else if (editing) {
      update.mutate({ id: editing.id, patch: input }, { onSuccess: () => setEditing(null) });
    }
  };

  const deleteTask = () => {
    if (editing && editing !== "new") {
      remove.mutate(editing.id, { onSuccess: () => setEditing(null) });
    }
  };

  return (
    <div
      contentEditable={false}
      className="my-2 rounded-lg border border-border bg-surface/60"
      data-task-database={dbType}
    >
      <Header
        view={view}
        label={rangeLabel(view, anchor)}
        onView={setView}
        onShift={shift}
        onToday={() => setAnchor(todayUTC())}
        onAdd={() => openNew()}
      />

      <div className="p-3">
        {inRange.isLoading ? (
          <p className="px-1 py-6 text-center text-sm text-muted">Loading tasks…</p>
        ) : view === "daily" ? (
          <DayList
            tasks={byDay.get(utcDayKey(anchor)) ?? []}
            onToggle={toggleDone}
            onOpen={setEditing}
            onAdd={() => openNew(utcDayKey(anchor))}
          />
        ) : (
          <CalendarGrid
            view={view}
            anchor={anchor}
            from={from}
            byDay={byDay}
            onToggle={toggleDone}
            onOpen={setEditing}
            onAddOnDay={(key) => openNew(key)}
          />
        )}

        <TaskSection title="Overdue" tasks={overdue} onToggle={toggleDone} onOpen={setEditing} accent />
        <TaskSection title="No due date" tasks={undated} onToggle={toggleDone} onOpen={setEditing} />
      </div>

      {editing !== null &&
        createPortal(
          <TaskModal
            initial={editing === "new" ? null : editing}
            defaultDate={editing === "new" ? prefillDate : null}
            dbType={dbType}
            onSave={saveTask}
            onDelete={editing !== "new" ? deleteTask : undefined}
            onClose={() => setEditing(null)}
            busy={create.isPending || update.isPending || remove.isPending}
          />,
          document.body
        )}
    </div>
  );
}

function rangeLabel(view: ViewKind, anchor: Date): string {
  if (view === "monthly") return `${monthName(anchor.getUTCMonth())} ${anchor.getUTCFullYear()}`;
  if (view === "weekly") {
    const start = startOfUTCWeek(anchor);
    const end = addDays(start, 6);
    return `${monthName(start.getUTCMonth()).slice(0, 3)} ${start.getUTCDate()} – ${monthName(
      end.getUTCMonth()
    ).slice(0, 3)} ${end.getUTCDate()}, ${end.getUTCFullYear()}`;
  }
  return `${weekdayName(anchor)}, ${monthName(anchor.getUTCMonth()).slice(0, 3)} ${anchor.getUTCDate()}, ${anchor.getUTCFullYear()}`;
}

// --- Header --------------------------------------------------------------------------------------

function Header({
  view,
  label,
  onView,
  onShift,
  onToday,
  onAdd,
}: {
  view: ViewKind;
  label: string;
  onView: (v: ViewKind) => void;
  onShift: (dir: -1 | 1) => void;
  onToday: () => void;
  onAdd: () => void;
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
      <div className="flex items-center gap-1">
        {(["daily", "weekly", "monthly"] as const).map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => onView(v)}
            className={
              "rounded px-2.5 py-1 text-xs font-medium capitalize transition-colors " +
              (view === v ? "bg-accent text-accent-contrast" : "text-muted hover:bg-surface-2")
            }
          >
            {v}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label="Previous"
          onClick={() => onShift(-1)}
          className="rounded px-2 py-1 text-sm text-muted hover:bg-surface-2"
        >
          ◀
        </button>
        <button
          type="button"
          onClick={onToday}
          className="min-w-[8rem] rounded px-2 py-1 text-center text-xs font-medium text-text hover:bg-surface-2"
          title="Jump to today"
        >
          {label}
        </button>
        <button
          type="button"
          aria-label="Next"
          onClick={() => onShift(1)}
          className="rounded px-2 py-1 text-sm text-muted hover:bg-surface-2"
        >
          ▶
        </button>
        <Button className="ml-1 px-2.5 py-1 text-xs" onClick={onAdd}>
          + Add task
        </Button>
      </div>
    </div>
  );
}

// --- Calendar grid -------------------------------------------------------------------------------

function CalendarGrid({
  view,
  anchor,
  from,
  byDay,
  onToggle,
  onOpen,
  onAddOnDay,
}: {
  view: ViewKind;
  anchor: Date;
  from: Date;
  byDay: Map<string, Task[]>;
  onToggle: (t: Task) => void;
  onOpen: (t: Task) => void;
  onAddOnDay: (dayKey: string) => void;
}): JSX.Element {
  const dayCount = view === "weekly" ? 7 : 42;
  const days = Array.from({ length: dayCount }, (_, i) => addDays(from, i));
  const todayKey = utcDayKey(todayUTC());
  const month = anchor.getUTCMonth();

  return (
    <div className="grid grid-cols-7 gap-px overflow-hidden rounded border border-border bg-border">
      {WEEKDAYS.map((w) => (
        <div key={w} className="bg-surface-2 px-2 py-1 text-center text-[0.65rem] font-medium text-muted">
          {w}
        </div>
      ))}
      {days.map((day) => {
        const key = utcDayKey(day);
        const inMonth = view === "weekly" || day.getUTCMonth() === month;
        const dayTasks = byDay.get(key) ?? [];
        return (
          <div
            key={key}
            className={
              "group min-h-[4.5rem] bg-surface p-1 " + (inMonth ? "" : "opacity-40")
            }
          >
            <div className="flex items-center justify-between">
              <span
                className={
                  "grid h-5 w-5 place-items-center rounded-full text-[0.7rem] " +
                  (key === todayKey ? "bg-accent text-accent-contrast" : "text-muted")
                }
              >
                {day.getUTCDate()}
              </span>
              <button
                type="button"
                aria-label={`Add task on ${key}`}
                onClick={() => onAddOnDay(key)}
                className="text-faint opacity-0 transition-opacity hover:text-text group-hover:opacity-100"
              >
                +
              </button>
            </div>
            <div className="mt-0.5 flex flex-col gap-0.5">
              {dayTasks.map((t) => (
                <TaskChip key={t.id} task={t} onToggle={onToggle} onOpen={onOpen} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function TaskChip({
  task,
  onToggle,
  onOpen,
}: {
  task: Task;
  onToggle: (t: Task) => void;
  onOpen: (t: Task) => void;
}): JSX.Element {
  const overdue = !task.completed && !!task.dueDate && new Date(task.dueDate) < todayUTC();
  return (
    <div className="flex items-center gap-1 rounded bg-surface-2/60 px-1 py-0.5 text-[0.7rem] hover:bg-surface-2">
      <input
        type="checkbox"
        checked={task.completed}
        onChange={() => onToggle(task)}
        aria-label={task.completed ? "Mark not done" : "Mark done"}
        className="h-3 w-3 shrink-0 accent-[var(--color-accent)]"
      />
      <button
        type="button"
        onClick={() => onOpen(task)}
        className={
          "min-w-0 flex-1 truncate text-left " +
          (task.completed ? "text-faint line-through" : overdue ? "text-accent" : "text-text")
        }
        title={task.title}
      >
        {task.title}
      </button>
    </div>
  );
}

// --- Lists (daily view + overdue/undated sections) -----------------------------------------------

function DayList({
  tasks,
  onToggle,
  onOpen,
  onAdd,
}: {
  tasks: Task[];
  onToggle: (t: Task) => void;
  onOpen: (t: Task) => void;
  onAdd: () => void;
}): JSX.Element {
  return (
    <div className="rounded border border-border">
      {tasks.length === 0 ? (
        <p className="px-3 py-6 text-center text-sm text-muted">Nothing scheduled.</p>
      ) : (
        <ul className="divide-y divide-border">
          {tasks.map((t) => (
            <TaskRow key={t.id} task={t} onToggle={onToggle} onOpen={onOpen} />
          ))}
        </ul>
      )}
      <button
        type="button"
        onClick={onAdd}
        className="w-full border-t border-border px-3 py-2 text-left text-xs text-muted hover:bg-surface-2"
      >
        + Add task
      </button>
    </div>
  );
}

function TaskSection({
  title,
  tasks,
  onToggle,
  onOpen,
  accent,
}: {
  title: string;
  tasks: Task[];
  onToggle: (t: Task) => void;
  onOpen: (t: Task) => void;
  accent?: boolean;
}): JSX.Element | null {
  if (tasks.length === 0) return null;
  return (
    <div className="mt-3">
      <p
        className={
          "mb-1 text-[0.7rem] font-semibold uppercase tracking-wide " +
          (accent ? "text-accent" : "text-muted")
        }
      >
        {title} ({tasks.length})
      </p>
      <ul className="divide-y divide-border rounded border border-border">
        {tasks.map((t) => (
          <TaskRow key={t.id} task={t} onToggle={onToggle} onOpen={onOpen} showDate />
        ))}
      </ul>
    </div>
  );
}

function TaskRow({
  task,
  onToggle,
  onOpen,
  showDate,
}: {
  task: Task;
  onToggle: (t: Task) => void;
  onOpen: (t: Task) => void;
  showDate?: boolean;
}): JSX.Element {
  return (
    <li className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-surface-2">
      <input
        type="checkbox"
        checked={task.completed}
        onChange={() => onToggle(task)}
        aria-label={task.completed ? "Mark not done" : "Mark done"}
        className="h-3.5 w-3.5 shrink-0 accent-[var(--color-accent)]"
      />
      <button
        type="button"
        onClick={() => onOpen(task)}
        className={
          "min-w-0 flex-1 truncate text-left " +
          (task.completed ? "text-faint line-through" : "text-text")
        }
      >
        {task.title}
      </button>
      {showDate && task.dueDate && (
        <span className="shrink-0 text-xs text-faint">{utcDayKey(new Date(task.dueDate))}</span>
      )}
    </li>
  );
}

// --- Add / edit modal ----------------------------------------------------------------------------

function TaskModal({
  initial,
  defaultDate,
  dbType,
  onSave,
  onDelete,
  onClose,
  busy,
}: {
  initial: Task | null;
  defaultDate: string | null;
  dbType: string;
  onSave: (input: TaskInput) => void;
  onDelete?: () => void;
  onClose: () => void;
  busy: boolean;
}): JSX.Element {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [dueDate, setDueDate] = useState(
    initial ? toDateInputValue(initial.dueDate) : defaultDate ?? ""
  );
  const [type, setType] = useState(initial?.type ?? dbType);
  const [completed, setCompleted] = useState(initial?.completed ?? false);

  const submit = () => {
    if (!title.trim()) return;
    onSave({
      title: title.trim(),
      description: description.trim() || null,
      dueDate: fromDateInputValue(dueDate),
      type: type.trim() || dbType,
      completed,
    });
  };

  const field = "w-full rounded border border-border bg-surface px-3 py-2 text-sm text-text placeholder:text-faint focus:border-ring focus:outline-none";

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="w-full max-w-md rounded-lg border border-border bg-surface p-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={initial ? "Edit task" : "New task"}
      >
        <h2 className="mb-3 text-sm font-semibold text-text">{initial ? "Edit task" : "New task"}</h2>
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs text-muted">
            Title
            <input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="What needs doing?"
              className={field}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
              }}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted">
            Description
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              placeholder="Optional details"
              className={field}
            />
          </label>
          <div className="flex gap-3">
            <label className="flex flex-1 flex-col gap-1 text-xs text-muted">
              Due date
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className={field}
              />
            </label>
            <label className="flex flex-1 flex-col gap-1 text-xs text-muted">
              Type
              <input
                value={type}
                onChange={(e) => setType(e.target.value)}
                className={field}
                placeholder={dbType}
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm text-text">
            <input
              type="checkbox"
              checked={completed}
              onChange={(e) => setCompleted(e.target.checked)}
              className="h-3.5 w-3.5 accent-[var(--color-accent)]"
            />
            Done
          </label>
        </div>
        <div className="mt-4 flex items-center justify-between">
          <div>
            {onDelete && (
              <button
                type="button"
                onClick={onDelete}
                disabled={busy}
                className="rounded px-2 py-1 text-xs text-accent hover:bg-surface-2 disabled:opacity-50"
              >
                Delete
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" className="px-3 py-1.5 text-xs" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button
              className="px-3 py-1.5 text-xs"
              onClick={submit}
              disabled={busy || !title.trim()}
            >
              {initial ? "Save" : "Add task"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
