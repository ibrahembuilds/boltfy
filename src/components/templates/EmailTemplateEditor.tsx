import { useCallback, useState } from "react";
import {
  DndContext,
  DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  type BlockAlign,
  type EmailBlock,
  type EmailBlockType,
  type HeadingSize,
  DEFAULT_BUTTON_BG,
  DEFAULT_TEXT_COLOR,
  blockWarning,
  newBlockId,
  renderBlockHtml,
} from "@/lib/emailBlocks";
import {
  AlertTriangle,
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Copy,
  GripVertical,
  Heading,
  Image as ImageIcon,
  Minus,
  MousePointerClick,
  MoveVertical,
  Pilcrow,
  Settings2,
  Trash2,
} from "lucide-react";

export type { EmailBlock } from "@/lib/emailBlocks";

const BLOCK_META: Record<EmailBlockType, { icon: typeof Heading; label: string; hint: string }> = {
  heading: { icon: Heading, label: "Heading", hint: "Big title" },
  text: { icon: Pilcrow, label: "Text", hint: "Paragraphs" },
  image: { icon: ImageIcon, label: "Image", hint: "From a URL" },
  button: { icon: MousePointerClick, label: "Button", hint: "Call to action" },
  divider: { icon: Minus, label: "Divider", hint: "Thin line" },
  spacer: { icon: MoveVertical, label: "Spacer", hint: "Empty space" },
};

function defaultsFor(type: EmailBlockType): Pick<EmailBlock, "content" | "settings"> {
  switch (type) {
    case "heading":
      return { content: "", settings: { align: "left", fontSize: "medium" } };
    case "button":
      return { content: "Learn more", settings: { align: "center", bgColor: DEFAULT_BUTTON_BG, color: "#ffffff" } };
    case "image":
      return { content: "", settings: { align: "center" } };
    default:
      return { content: "", settings: { align: "left" } };
  }
}

function Placeholder({ block }: { block: EmailBlock }) {
  const { icon: Icon, label } = BLOCK_META[block.type];
  const text =
    block.type === "image"
      ? "Image: paste a URL in the settings panel"
      : block.type === "button"
        ? "Button: add a label and a link"
        : `${label}: click to write`;
  return (
    <div className="flex items-center justify-center gap-2 rounded-md border border-dashed border-slate-300 py-6 text-sm text-slate-400">
      <Icon className="h-4 w-4" />
      {text}
    </div>
  );
}

interface SortableBlockProps {
  block: EmailBlock;
  index: number;
  count: number;
  isSelected: boolean;
  onSelect: () => void;
  onMove: (delta: -1 | 1) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

function SortableBlock({ block, index, count, isSelected, onSelect, onMove, onDuplicate, onDelete }: SortableBlockProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: block.id,
  });
  // Already escaped and URL-checked by renderBlockHtml (see emailBlocks.ts), so it is safe to inject.
  const html = renderBlockHtml(block);
  const warning = blockWarning(block);
  const label = BLOCK_META[block.type].label;

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "group relative rounded-lg border-2 transition-colors",
        isDragging ? "z-10 border-indigo-400 bg-white opacity-80 shadow-xl" : "border-transparent",
        isSelected ? "border-indigo-500" : "hover:border-slate-200",
      )}
    >
      {/* Block toolbar: always visible when selected, on hover otherwise (and always on touch screens). */}
      <div
        className={cn(
          "absolute -top-3.5 right-2 z-10 flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-0.5 shadow-sm transition-opacity",
          isSelected ? "opacity-100" : "opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100",
        )}
      >
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={`Drag to reorder ${label} block (or press space, then arrow keys)`}
          className="cursor-grab rounded p-1 text-slate-500 hover:bg-slate-100 active:cursor-grabbing"
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label="Move up"
          disabled={index === 0}
          onClick={() => onMove(-1)}
          className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30"
        >
          <ArrowUp className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label="Move down"
          disabled={index === count - 1}
          onClick={() => onMove(1)}
          className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30"
        >
          <ArrowDown className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label="Duplicate block"
          onClick={onDuplicate}
          className="rounded p-1 text-slate-500 hover:bg-slate-100"
        >
          <Copy className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label="Delete block"
          onClick={onDelete}
          className="rounded p-1 text-red-500 hover:bg-red-50"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      <div
        role="button"
        tabIndex={0}
        aria-label={`${label} block${isSelected ? ", selected" : ""}`}
        aria-pressed={isSelected}
        onClick={onSelect}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect();
          }
        }}
        className="cursor-pointer rounded-md px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
      >
        {html ? (
          // pointer-events-none: links inside the email must not navigate away from the editor.
          <div className="pointer-events-none [&>*:last-child]:!mb-0" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <Placeholder block={block} />
        )}
      </div>
      {warning && (block.type === "image" || block.type === "button") && (
        <p className="flex items-center gap-1 px-3 pb-2 text-xs text-amber-600">
          <AlertTriangle className="h-3 w-3" />
          {warning}
        </p>
      )}
    </div>
  );
}

function ColorField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-9 w-12 cursor-pointer rounded-md border border-input bg-background p-1"
        />
        <code className="text-xs text-muted-foreground">{value}</code>
      </div>
    </div>
  );
}

function BlockSettings({ block, onUpdate }: { block: EmailBlock; onUpdate: (updates: Partial<EmailBlock>) => void }) {
  const set = (key: keyof EmailBlock["settings"], value: string) => onUpdate({ settings: { ...block.settings, [key]: value } });
  const warning = blockWarning(block);
  const hasText = block.type === "heading" || block.type === "text" || block.type === "button";
  const hasAlign = block.type !== "divider" && block.type !== "spacer";
  const id = (name: string) => `block-${block.id}-${name}`;

  return (
    <div className="space-y-4">
      {hasText && (
        <div className="space-y-1.5">
          <Label htmlFor={id("content")}>{block.type === "button" ? "Button label" : "Text"}</Label>
          {block.type === "button" ? (
            <Input id={id("content")} value={block.content} maxLength={80} onChange={(e) => onUpdate({ content: e.target.value })} />
          ) : (
            <Textarea
              id={id("content")}
              value={block.content}
              onChange={(e) => onUpdate({ content: e.target.value })}
              placeholder={block.type === "heading" ? "Big news, {{first_name}}!" : "Write here. Leave a blank line between paragraphs."}
              rows={block.type === "text" ? 6 : 2}
              autoFocus
            />
          )}
          {block.type !== "button" && (
            <p className="text-xs text-muted-foreground">
              Use <code>{"{{first_name}}"}</code> to personalise.
            </p>
          )}
        </div>
      )}

      {block.type === "heading" && (
        <div className="space-y-1.5">
          <Label>Size</Label>
          <div className="flex gap-1.5">
            {(["small", "medium", "large"] as HeadingSize[]).map((size) => (
              <Button
                key={size}
                type="button"
                size="sm"
                variant={(block.settings.fontSize ?? "medium") === size ? "default" : "outline"}
                className="flex-1 capitalize"
                onClick={() => set("fontSize", size)}
              >
                {size}
              </Button>
            ))}
          </div>
        </div>
      )}

      {block.type === "image" && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor={id("src")}>Image URL</Label>
            <Input
              id={id("src")}
              type="url"
              value={block.content}
              onChange={(e) => onUpdate({ content: e.target.value })}
              placeholder="https://example.com/banner.jpg"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={id("alt")}>Alt text</Label>
            <Input
              id={id("alt")}
              value={block.settings.alt ?? ""}
              onChange={(e) => set("alt", e.target.value)}
              placeholder="Describe the image for screen readers"
            />
          </div>
        </>
      )}

      {(block.type === "button" || block.type === "image") && (
        <div className="space-y-1.5">
          <Label htmlFor={id("link")}>{block.type === "button" ? "Link" : "Link (optional)"}</Label>
          <Input
            id={id("link")}
            type="url"
            value={block.settings.link ?? ""}
            onChange={(e) => set("link", e.target.value)}
            placeholder="https://example.com"
          />
        </div>
      )}

      {block.type === "button" && (
        <div className="grid grid-cols-2 gap-3">
          <ColorField
            id={id("bg")}
            label="Button colour"
            value={block.settings.bgColor || DEFAULT_BUTTON_BG}
            onChange={(v) => set("bgColor", v)}
          />
          <ColorField id={id("fg")} label="Label colour" value={block.settings.color || "#ffffff"} onChange={(v) => set("color", v)} />
        </div>
      )}

      {(block.type === "heading" || block.type === "text") && (
        <ColorField id={id("color")} label="Text colour" value={block.settings.color || DEFAULT_TEXT_COLOR} onChange={(v) => set("color", v)} />
      )}

      {hasAlign && (
        <div className="space-y-1.5">
          <Label>Alignment</Label>
          <div className="flex gap-1.5">
            {(
              [
                ["left", AlignLeft],
                ["center", AlignCenter],
                ["right", AlignRight],
              ] as [BlockAlign, typeof AlignLeft][]
            ).map(([align, Icon]) => {
              const current = block.settings.align ?? (block.type === "image" || block.type === "button" ? "center" : "left");
              return (
                <Button
                  key={align}
                  type="button"
                  size="sm"
                  variant={current === align ? "default" : "outline"}
                  aria-label={`Align ${align}`}
                  aria-pressed={current === align}
                  className="flex-1"
                  onClick={() => set("align", align)}
                >
                  <Icon className="h-4 w-4" />
                </Button>
              );
            })}
          </div>
        </div>
      )}

      {(block.type === "divider" || block.type === "spacer") && (
        <p className="text-sm text-muted-foreground">This block has no settings. Drag it, or use the arrows, to position it.</p>
      )}

      {warning && (
        <p className="flex items-start gap-1.5 rounded-md bg-amber-50 p-2 text-xs text-amber-700 dark:bg-amber-500/10 dark:text-amber-400">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {warning}
        </p>
      )}
    </div>
  );
}

interface EmailTemplateEditorProps {
  blocks: EmailBlock[];
  onBlocksChange: (blocks: EmailBlock[]) => void;
}

export function EmailTemplateEditor({ blocks, onBlocksChange }: EmailTemplateEditorProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = blocks.find((b) => b.id === selectedId) ?? null;

  const sensors = useSensors(
    // A small distance so a click selects a block instead of starting a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const addBlock = (type: EmailBlockType) => {
    const block: EmailBlock = { id: newBlockId(), type, ...defaultsFor(type) };
    // Insert after the selected block, so building an email top-to-bottom feels natural.
    const at = selected ? blocks.findIndex((b) => b.id === selected.id) + 1 : blocks.length;
    onBlocksChange([...blocks.slice(0, at), block, ...blocks.slice(at)]);
    setSelectedId(block.id);
  };

  const updateBlock = useCallback(
    (id: string, updates: Partial<EmailBlock>) => onBlocksChange(blocks.map((b) => (b.id === id ? { ...b, ...updates } : b))),
    [blocks, onBlocksChange],
  );

  const deleteBlock = (id: string) => {
    const index = blocks.findIndex((b) => b.id === id);
    const next = blocks.filter((b) => b.id !== id);
    onBlocksChange(next);
    if (selectedId === id) setSelectedId(next[Math.min(index, next.length - 1)]?.id ?? null);
  };

  const duplicateBlock = (id: string) => {
    const index = blocks.findIndex((b) => b.id === id);
    if (index < 0) return;
    const copy: EmailBlock = { ...blocks[index], id: newBlockId(), settings: { ...blocks[index].settings } };
    onBlocksChange([...blocks.slice(0, index + 1), copy, ...blocks.slice(index + 1)]);
    setSelectedId(copy.id);
  };

  const moveBlock = (id: string, delta: -1 | 1) => {
    const from = blocks.findIndex((b) => b.id === id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= blocks.length) return;
    onBlocksChange(arrayMove(blocks, from, to));
  };

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = blocks.findIndex((b) => b.id === active.id);
    const to = blocks.findIndex((b) => b.id === over.id);
    if (from >= 0 && to >= 0) onBlocksChange(arrayMove(blocks, from, to));
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[200px_minmax(0,1fr)_300px]">
      {/* Palette */}
      <aside className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Add a block</h3>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 lg:grid-cols-2">
          {(Object.keys(BLOCK_META) as EmailBlockType[]).map((type) => {
            const { icon: Icon, label, hint } = BLOCK_META[type];
            return (
              <button
                key={type}
                type="button"
                onClick={() => addBlock(type)}
                title={hint}
                className="flex flex-col items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-3 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Icon className="h-5 w-5 text-primary" />
                {label}
              </button>
            );
          })}
        </div>
        <p className="hidden text-xs text-muted-foreground lg:block">
          New blocks go below the selected one. Drag the <GripVertical className="inline h-3 w-3" /> handle to reorder.
        </p>
      </aside>

      {/* Canvas: styled like the email that is actually sent (white card, logo, footer). */}
      <section aria-label="Email canvas" className="rounded-xl border border-border bg-slate-100 p-4 sm:p-8 dark:bg-slate-900/60">
        <div
          className="mx-auto max-w-[600px] rounded-2xl bg-white px-4 py-8 text-[16px] leading-[1.7] text-slate-800 shadow-sm sm:px-8"
          style={{ fontFamily: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif" }}
          onClick={(e) => e.target === e.currentTarget && setSelectedId(null)}
        >
          <div className="mb-6 flex justify-center">
            <img src="/email-logo.png" alt="" width={48} height={48} className="rounded-xl" />
          </div>

          {blocks.length === 0 ? (
            <div className="rounded-lg border-2 border-dashed border-slate-200 px-6 py-14 text-center text-slate-500">
              <p className="font-medium text-slate-700">Your email is empty</p>
              <p className="mt-1 text-sm">Pick a block on the left to start, e.g. a Heading then some Text.</p>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                {(["heading", "text", "button"] as EmailBlockType[]).map((type) => (
                  <Button key={type} type="button" size="sm" variant="outline" onClick={() => addBlock(type)}>
                    + {BLOCK_META[type].label}
                  </Button>
                ))}
              </div>
            </div>
          ) : (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              <SortableContext items={blocks.map((b) => b.id)} strategy={verticalListSortingStrategy}>
                <div className="space-y-3">
                  {blocks.map((block, index) => (
                    <SortableBlock
                      key={block.id}
                      block={block}
                      index={index}
                      count={blocks.length}
                      isSelected={block.id === selectedId}
                      onSelect={() => setSelectedId(block.id)}
                      onMove={(delta) => moveBlock(block.id, delta)}
                      onDuplicate={() => duplicateBlock(block.id)}
                      onDelete={() => deleteBlock(block.id)}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          )}
        </div>
        <p className="mx-auto mt-3 max-w-[600px] text-center text-xs text-muted-foreground">
          When sent, every email ends with an unsubscribe link and your postal address from Settings.
        </p>
      </section>

      {/* Settings for the selected block */}
      <aside className="lg:sticky lg:top-6 lg:self-start">
        <div className="rounded-xl border border-border bg-card">
          <div className="flex items-center gap-2 border-b border-border px-4 py-3 text-sm font-medium">
            <Settings2 className="h-4 w-4 text-muted-foreground" />
            {selected ? `${BLOCK_META[selected.type].label} settings` : "Block settings"}
          </div>
          <div className="p-4">
            {selected ? (
              <BlockSettings key={selected.id} block={selected} onUpdate={(u) => updateBlock(selected.id, u)} />
            ) : (
              <p className="text-sm text-muted-foreground">Select a block in the email to edit it.</p>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
