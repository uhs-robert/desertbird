// The bridge presets: what Off, Read mail and Everything set. The Settings page and `:bridge` share this table, so they cannot disagree.

import type { SettingName, Settings } from "./settings.ts";

export const BRIDGE_PRESETS = ["off", "read", "all"] as const;
export type BridgePreset = (typeof BRIDGE_PRESETS)[number];

export const BRIDGE_PRESET_LABELS: Record<BridgePreset, string> = { off: "Off", read: "Read mail", all: "Everything" };

type BridgeSettingName = Extract<SettingName, `bridge${string}`>;

/** The narrowest preset that turns each bridge setting on. `never_written` is a guard no preset touches. Every setting named `bridge...` needs a row, so a new one does not compile until someone says which preset may open it. */
const BRIDGE_PRESET_LEVELS: Record<BridgeSettingName, "read" | "all" | "never_written"> = {
    bridge: "read",
    bridge_share_folders: "read",
    bridge_share_headers: "read",
    bridge_share_bodies: "read",
    bridge_share_attachments: "read",
    bridge_share_attachment_files: "read",
    bridge_share_contacts: "read",
    bridge_share_tags: "all",
    bridge_allow_drafts: "all",
    bridge_allow_actions: "all",
    bridge_allow_link_downloads: "all",
    bridge_confirm_actions: "never_written",
    // Sending mail is chosen by itself, never as part of a level.
    bridge_allow_send: "never_written",
};

export type BridgePresetValues = Partial<Record<BridgeSettingName, boolean>>;

/** The settings a preset writes and their values. Off writes only `bridge`, so the other choices are there when the bridge comes back on. */
export function bridge_preset_values(preset: BridgePreset): BridgePresetValues {
    if (preset === "off") return { bridge: false };
    const written = Object.entries(BRIDGE_PRESET_LEVELS).filter(([, level]) => level !== "never_written");
    return Object.fromEntries(written.map(([name, level]) => [name, preset === "all" || level === "read"]));
}

export const is_bridge_setting = (name: SettingName): name is BridgeSettingName => Object.hasOwn(BRIDGE_PRESET_LEVELS, name);

/** The preset the settings match, or `custom`. It is computed each time and never stored. */
export function current_bridge_preset(settings: Pick<Settings, BridgeSettingName>): BridgePreset | "custom" {
    const matches = (preset: BridgePreset) => Object.entries(bridge_preset_values(preset)).every(([name, value]) => settings[name as BridgeSettingName] === value);
    return BRIDGE_PRESETS.find(matches) ?? "custom";
}
