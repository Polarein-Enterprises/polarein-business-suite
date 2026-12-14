"use client";

/*
 * Icon picker for teamspaces (and anything else with the same value shape): Emoji, Icons, Upload, plus Remove.
 * Value scheme: src/lib/teamspace-icon.ts. Picking an emoji or icon clears the image, since an image wins.
 */
import { Popover as RP, Tabs } from "radix-ui";
import { useEffect, useId, useState, type DragEvent, type ReactNode } from "react";
import { DEFAULT_ICONS, ICON_IMAGE_TYPES, ICON_PREFIX, MAX_ICON_BYTES } from "@/lib/teamspace-icon";
import { uploadFile } from "@/lib/upload-client";
import { Button } from "./Button";
import { Input } from "./Input";
import { DEFAULT_ICON_GLYPHS } from "./TeamspaceIcon";
import { IconUpload } from "./icons";
import { cx } from "./cx";

export type IconValue = { emoji: string | null; url: string | null };

/** Common emoji with search words. */
const EMOJI = `🏢 office building company|🏭 factory industry|🏠 home house|🏗️ construction build|🏦 bank finance|🏥 hospital health|🏫 school education|🛒 cart shop store|📦 box package product|🚚 truck delivery logistics|✈️ plane travel|🚀 rocket launch startup|🛰️ satellite space|🧭 compass direction strategy|🗺️ map plan|🎯 target goal|🏆 trophy win|🥇 medal first|⭐ star favorite|✨ sparkles new|🔥 fire hot|⚡ bolt energy fast|💡 bulb idea|🧠 brain think|🧪 test lab science|🔬 microscope research|🧬 dna bio|💊 pill pharma|🩺 doctor medical|💻 laptop computer dev|🖥️ desktop computer|📱 phone mobile app|⌨️ keyboard code|🖱️ mouse|🤖 robot ai bot|⚙️ gear settings ops|🛠️ tools build|🔧 wrench fix|🔨 hammer|🔩 bolt hardware|🧰 toolbox|🔒 lock security|🔑 key access|🛡️ shield security|📊 chart bar data|📈 chart up growth|📉 chart down|💰 money bag finance|💵 dollar cash|💳 card payment|🧾 receipt invoice|🪙 coin|📅 calendar date|🗓️ calendar plan|⏰ alarm time|⏱️ stopwatch|📝 memo note write|📄 page doc|📃 doc|📑 tabs docs|📁 folder|🗂️ dividers files|📚 books library|📖 book read|📓 notebook|✏️ pencil edit|🖊️ pen|📌 pin|📎 clip|📮 mail post|📧 email|💬 chat speech|🗣️ speaking|📣 megaphone marketing|📢 loudspeaker announce|📞 phone call support|🎧 headphones support|🤝 handshake deal sales partner|👥 people team|👤 person user|👋 wave hello|🙌 hands celebrate|💼 briefcase business work|🎨 palette design art|🖌️ brush design|🖼️ picture image|📷 camera photo|🎬 film video|🎵 music|🎤 mic podcast|🎮 game|🧩 puzzle|🎲 dice|🎁 gift|🎉 party celebrate|🌍 globe world|🌐 web internet|🌱 seedling growth|🌳 tree|🍀 clover luck|🌸 flower|🌊 wave water|☀️ sun|🌙 moon|☁️ cloud|❄️ snow|☕ coffee|🍕 pizza|🍎 apple|🐝 bee|🦊 fox|🐙 octopus|🦄 unicorn|✅ check done|☑️ check box|❌ cross|⚠️ warning|❤️ heart love|💙 blue heart|💚 green heart|🟢 green|🔵 blue|🟣 purple|🟠 orange|🔴 red|⚫ black`
  .split("|")
  .map((s) => {
    const [e, ...words] = s.split(" ");
    return { e, words: words.join(" ") };
  });

const tabClass = "-mb-px h-8 border-b-2 border-transparent px-1 text-sm font-medium text-ink-3 transition-colors hover:text-ink-2 data-[state=active]:border-accent data-[state=active]:text-ink";
const cellClass = "grid size-8 place-items-center rounded-sm transition-colors focus-visible:outline-2 focus-visible:outline-(--accent-mark)";

export function IconPicker({ value, onChange, trigger, align = "start" }: { value: IconValue; onChange: (v: IconValue) => void; trigger: ReactNode; align?: "start" | "center" | "end" }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const pick = (v: IconValue) => {
    onChange(v);
    setOpen(false);
  };
  const query = q.trim().toLowerCase();
  const emoji = query ? EMOJI.filter((x) => x.words.includes(query) || x.e === query) : EMOJI;
  return (
    <RP.Root open={open} onOpenChange={setOpen}>
      <RP.Trigger asChild>{trigger}</RP.Trigger>
      <RP.Portal>
        <RP.Content align={align} sideOffset={6} collisionPadding={12} className="pop-in z-50 w-80 max-w-[calc(100vw-24px)] rounded-md bg-overlay p-3 shadow-md">
          <Tabs.Root defaultValue={value.url ? "upload" : value.emoji?.startsWith(ICON_PREFIX) ? "icons" : "emoji"}>
            <div className="flex items-center justify-between gap-2 border-b border-line">
              <Tabs.List aria-label="Icon type" className="flex gap-3">
                <Tabs.Trigger value="emoji" className={tabClass}>Emoji</Tabs.Trigger>
                <Tabs.Trigger value="icons" className={tabClass}>Icons</Tabs.Trigger>
                <Tabs.Trigger value="upload" className={tabClass}>Upload</Tabs.Trigger>
              </Tabs.List>
              {value.emoji || value.url ? (
                <button type="button" onClick={() => pick({ emoji: null, url: null })} className="h-7 rounded-sm px-2 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink">
                  Remove
                </button>
              ) : null}
            </div>
            <Tabs.Content value="emoji" className="flex flex-col gap-2 pt-3 outline-none">
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search emoji" aria-label="Search emoji" autoFocus />
              <div className="grid max-h-56 grid-cols-8 gap-1 overflow-y-auto">
                {emoji.map((x) => (
                  <button key={x.e} type="button" title={x.words} aria-label={x.words.split(" ")[0]} onClick={() => pick({ emoji: x.e, url: null })} className={cx(cellClass, "text-lg hover:bg-hover")}>
                    {x.e}
                  </button>
                ))}
              </div>
              {emoji.length ? null : <p className="py-4 text-center text-sm text-ink-3">No emoji match “{q}”.</p>}
            </Tabs.Content>
            <Tabs.Content value="icons" className="pt-3 outline-none">
              <div className="grid max-h-64 grid-cols-8 gap-1 overflow-y-auto">
                {DEFAULT_ICONS.map((name) => {
                  const Glyph = DEFAULT_ICON_GLYPHS[name];
                  const on = value.emoji === ICON_PREFIX + name && !value.url;
                  return (
                    <button key={name} type="button" title={name} aria-label={name} aria-pressed={on} onClick={() => pick({ emoji: ICON_PREFIX + name, url: null })} className={cx(cellClass, on ? "bg-accent text-accent-ink hover:bg-accent-hover" : "text-ink-2 hover:bg-hover hover:text-ink")}>
                      <Glyph size={18} />
                    </button>
                  );
                })}
              </div>
            </Tabs.Content>
            <Tabs.Content value="upload" className="pt-3 outline-none">
              <UploadTab current={value.url} onDone={(url) => pick({ emoji: value.emoji, url })} />
            </Tabs.Content>
          </Tabs.Root>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

function UploadTab({ current, onDone }: { current: string | null; onDone: (url: string) => void }) {
  const inputId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  useEffect(() => {
    if (!file) return setPreview(null);
    const u = URL.createObjectURL(file);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  const choose = (f: File | undefined) => {
    setError(undefined);
    if (!f) return;
    if (!ICON_IMAGE_TYPES.includes(f.type)) return setError("Use a PNG, JPEG, WebP or GIF. SVG can't be shown as an icon.");
    if (f.size > MAX_ICON_BYTES) return setError("Icons can be up to 2 MB.");
    setFile(f);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    choose(e.dataTransfer.files[0]);
  };
  const upload = async () => {
    if (!file) return;
    setBusy(true);
    try {
      onDone(await uploadFile(file));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't upload the image.");
    } finally {
      setBusy(false);
    }
  };
  const shown = preview ?? current;
  return (
    <div className="flex flex-col gap-3">
      <label
        htmlFor={inputId}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cx("flex cursor-pointer items-center gap-3 rounded-md border border-dashed p-3 text-sm transition-colors", over ? "border-accent bg-accent-soft text-ink" : "border-line-strong bg-field text-ink-2 hover:bg-hover hover:text-ink")}
      >
        {shown ? (
          <img src={shown} alt="Icon preview" className="size-14 shrink-0 rounded-full bg-white object-contain p-2" />
        ) : (
          <span className="grid size-14 shrink-0 place-items-center rounded-lg border border-line bg-surface text-ink-3">
            <IconUpload size={18} />
          </span>
        )}
        <span className="flex flex-col gap-0.5">
          <span>{file ? file.name : "Choose or drop an image"}</span>
          <span className="text-xs text-ink-3">PNG, JPEG, WebP or GIF, up to 2 MB. Shown as a square.</span>
        </span>
      </label>
      <input id={inputId} type="file" accept={ICON_IMAGE_TYPES.join(",")} className="sr-only" onChange={(e) => choose(e.target.files?.[0])} />
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
      <Button variant="primary" size="sm" onClick={upload} disabled={!file || busy}>
        {busy ? "Uploading…" : "Use this image"}
      </Button>
    </div>
  );
}
