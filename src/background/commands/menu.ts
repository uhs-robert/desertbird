import type { CommandGroup } from "./define.ts";

// Keys that move the selection of an open Thunderbird menu or popup. The `menukeys` Experiment runs them in the window, so they carry no handler here. They live in `menu_keys` and not in `normal_keys`, because j and k are the list motions of the mail tab and the menu keys only act while a popup is open. No tab kind offers the `menu` need, so no tab tree takes them.
export const menu: CommandGroup = {
    commands: {
        "menu.down": { runs_in: "chrome", needs: ["menu"], cli_closed: "it moves in a native menu that a person has open, and a run has no person at the menu", label: "Menu down", intent: "Move the selection of the open menu down by one item." },
        "menu.up": { runs_in: "chrome", needs: ["menu"], cli_closed: "it moves in a native menu that a person has open, and a run has no person at the menu", label: "Menu up", intent: "Move the selection of the open menu up by one item." },
        "menu.left": { runs_in: "chrome", needs: ["menu"], cli_closed: "it moves in a native menu that a person has open, and a run has no person at the menu", label: "Menu left", intent: "Close the open submenu or go to the previous menu." },
        "menu.right": { runs_in: "chrome", needs: ["menu"], cli_closed: "it moves in a native menu that a person has open, and a run has no person at the menu", label: "Menu right", intent: "Open the submenu or go to the next menu." },
    },
    normal_keys: {},
    menu_keys: {
        j: { id: "menu.down" },
        k: { id: "menu.up" },
        h: { id: "menu.left" },
        l: { id: "menu.right" },
    },
};
