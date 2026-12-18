import { useState } from "react";
import { newId } from "../../../core/ids";
import { activePersona, PERSONAS } from "../../../shared/personas";
import { MAX_PERSONAS, personaSchema, type CustomPersona, type SettingsUpdate } from "../shared";
import { useBootstrap, useSaveSettings } from "../hooks";
import { Button, Card, Field, Hint, Select, Sheet, TextArea, TextInput, toast, useConfirm } from "./ui";

export function PersonaSettings() {
  const bootstrap = useBootstrap();
  const settings = bootstrap.data?.settings.assistant;
  const save = useSaveSettings();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<CustomPersona | null>(null);
  if (!settings) return null;
  const selected = activePersona(settings);
  const custom = settings.customPersonas;
  const currentCustom = custom.find((role) => role.id === selected.id);
  const busy = save.isPending;

  const persist = async (patch: SettingsUpdate["assistant"], label: string) => {
    try {
      await save.mutateAsync({ assistant: patch });
      toast(label, "success");
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : "角色卡没有保存", "error");
      return false;
    }
  };

  const savePersona = async () => {
    const parsed = personaSchema.safeParse(editing);
    if (!parsed.success) return;
    const role = parsed.data;
    const list = custom.some((item) => item.id === role.id)
      ? custom.map((item) => item.id === role.id ? role : item)
      : [...custom, role];
    if (await persist({ customPersonas: list, activePersonaId: role.id }, "已保存并启用角色卡")) setEditing(null);
  };

  const removePersona = async (role: CustomPersona) => {
    const agreed = await confirm({ title: "删除这张角色卡？", message: `会删除「${role.name}」，助手将使用拾光的默认角色。`, confirmText: "删除", danger: true });
    if (agreed) await persist({ activePersonaId: PERSONAS[0].id, customPersonas: custom.filter((item) => item.id !== role.id) }, "已删除角色卡");
  };

  return (
    <Card className="p-5">
      <div className="flex items-center gap-1.5">
        <h2 className="font-display text-[18px] font-semibold">AI 角色卡</h2>
        <Hint about="AI 角色卡" text="选择助手回复的语气和长短。使用本机规则时，回答沿用固定文案。" />
      </div>
      <div className="mt-4 space-y-3">
        <Field label="使用中的角色">
          <Select
            disabled={busy}
            value={selected.id}
            options={[...PERSONAS, ...custom].map((role) => ({ value: role.id, label: role.name }))}
            onChange={(id) => void persist({ activePersonaId: id }, "已切换角色")}
          />
        </Field>
        <p className="rounded-2xl border border-line bg-paper/70 px-3 py-2.5 text-[13px] leading-relaxed text-ink">{selected.instructions}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy || custom.length >= MAX_PERSONAS} onClick={() => setEditing({ id: newId("persona"), name: "", instructions: "" })}>新建角色卡</Button>
          {currentCustom && (
            <>
              <Button variant="outline" disabled={busy} onClick={() => setEditing(currentCustom)}>编辑角色卡</Button>
              <Button variant="ghost" disabled={busy} onClick={() => void removePersona(currentCustom)}>删除角色卡</Button>
            </>
          )}
        </div>
        {custom.length >= MAX_PERSONAS && <p className="text-[12px] text-ink-soft">已存满 {MAX_PERSONAS} 张自定义卡，可编辑或删除现有角色。</p>}
      </div>
      <Sheet open={editing !== null} onClose={() => { if (!busy) setEditing(null); }} title={currentCustom?.id === editing?.id ? "编辑角色卡" : "新建角色卡"}>
        {editing && (
          <div className="space-y-4">
            <Field label="角色名称">
              <TextInput value={editing.name} maxLength={24} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </Field>
            <Field label="表达方式" hint="例如：先给我一句结论，再用两条短句说明原因。">
              <TextArea value={editing.instructions} maxLength={400} onChange={(e) => setEditing({ ...editing, instructions: e.target.value })} />
            </Field>
            <Button block loading={busy} disabled={!editing.name.trim() || !editing.instructions.trim()} onClick={() => void savePersona()}>保存并启用</Button>
          </div>
        )}
      </Sheet>
    </Card>
  );
}
