// YSM roulette/config metadata. Field meanings follow the official YSM wiki:
// extra_animation normal values are user animations; #values/#keys are menus or config buttons;
// extra_animation_buttons[].config_forms drive v.* values. This layer does not invent options.

export interface YsmAction {
  id: string;
  label: string;
  group: string;
  clipName: string;
  kind: "standard" | "extra";
}
export interface YsmRadioOption { label: string; statement: string; }
export interface YsmFormField {
  id: string;
  type: "checkbox" | "radio" | "range";
  title: string;
  description: string;
  value: string;
  min?: number;
  max?: number;
  step?: number;
  options?: YsmRadioOption[];
}
export interface YsmFormGroup { id: string; name: string; fields: YsmFormField[]; }
export interface YsmFeatures { actions: YsmAction[]; formGroups: YsmFormGroup[]; }

type Obj = Record<string, unknown>;
const asObj = (value: unknown): Obj | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Obj : null;

const STANDARD_ACTIONS: Array<[string, string]> = [
  ["idle", "待机"], ["walk", "行走"], ["run", "奔跑"], ["sneak", "潜行移动"], ["sneaking", "潜行待机"],
  ["jump", "跳跃"], ["fly", "飞行"], ["elytra_fly", "鞘翅飞行"], ["swim", "游泳"], ["swim_stand", "站立游泳"],
  ["climb", "攀爬"], ["climbing", "趴伏移动"], ["ride", "骑乘"], ["ride_pig", "骑猪"], ["boat", "乘船"],
  ["sit", "坐下"], ["sleep", "睡觉"], ["attacked", "受击"],
];

function collectActions(properties: Obj, clipNames: ReadonlySet<string>): YsmAction[] {
  const actions: YsmAction[] = [];
  const used = new Set<string>();
  for (const [clip, label] of STANDARD_ACTIONS) {
    if (!clipNames.has(clip)) continue;
    actions.push({ id: `std:${clip}`, label, group: "基础动作", clipName: clip, kind: "standard" });
    used.add(clip);
  }
  const extraAnim = asObj(properties.extra_animation) ?? {};
  const addExtra = (key: string, value: unknown, group: string): void => {
    if (key.startsWith("#") || typeof value !== "string" || value.startsWith("#") || !value.trim()) return;
    if (!clipNames.has(key) || used.has(key)) return;
    actions.push({ id: `extra:${key}`, label: value.trim(), group, clipName: key, kind: "extra" });
    used.add(key);
  };
  for (const [key, value] of Object.entries(extraAnim)) addExtra(key, value, "其他动画");
  const classified = new Set<string>();
  for (const rawGroup of Array.isArray(properties.extra_animation_classify) ? properties.extra_animation_classify : []) {
    const group = asObj(rawGroup);
    if (!group || typeof group.id !== "string") continue;
    const id = group.id;
    const nested = asObj(group.extra_animation);
    if (!nested) continue;
    const heading = extraAnim[`#${id}`];
    const title = typeof group.name === "string" && group.name ? group.name : typeof heading === "string" ? heading : id;
    for (const [key, value] of Object.entries(nested)) {
      classified.add(key);
      addExtra(key, value, title);
    }
  }
  return actions;
}

function collectForms(properties: Obj): YsmFormGroup[] {
  const groups: YsmFormGroup[] = [];
  const buttons = Array.isArray(properties.extra_animation_buttons) ? properties.extra_animation_buttons : [];
  for (let gi = 0; gi < buttons.length; gi++) {
    const button = asObj(buttons[gi]);
    if (!button) continue;
    const groupId = typeof button.id === "string" && button.id ? button.id : `button-${gi}`;
    const name = typeof button.name === "string" && button.name ? button.name : groupId;
    const fields: YsmFormField[] = [];
    const forms = Array.isArray(button.config_forms) ? button.config_forms : [];
    for (let fi = 0; fi < forms.length; fi++) {
      const form = asObj(forms[fi]);
      if (!form || typeof form.value !== "string" || !form.value.trim()) continue;
      const type = form.type;
      if (type !== "checkbox" && type !== "radio" && type !== "range") continue;
      const base = {
        id: `${groupId}:${fi}`, type, title: typeof form.title === "string" ? form.title : form.value,
        description: typeof form.description === "string" ? form.description : "", value: form.value.trim(),
      } as const;
      if (type === "range") {
        const min = typeof form.min === "number" ? form.min : 0;
        const max = typeof form.max === "number" ? form.max : 1;
        const step = typeof form.step === "number" && form.step > 0 ? form.step : 0.1;
        fields.push({ ...base, min, max, step });
      } else if (type === "radio") {
        const labels = asObj(form.labels) ?? {};
        const options = Object.entries(labels).filter((entry): entry is [string, string] => typeof entry[1] === "string")
          .map(([label, statement]) => ({ label, statement }));
        if (options.length) fields.push({ ...base, options });
      } else {
        fields.push(base);
      }
    }
    if (fields.length) groups.push({ id: groupId, name, fields });
  }
  return groups;
}

export function extractYsmFeatures(properties: Obj | null | undefined, clipNames: ReadonlySet<string>): YsmFeatures {
  const props = properties ?? {};
  return { actions: collectActions(props, clipNames), formGroups: collectForms(props) };
}
