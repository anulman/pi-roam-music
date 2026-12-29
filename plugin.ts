import { plugin, str } from "@earendil-works/pi-roam/v1";
export const music = plugin("anulman.music");
export const messages = music.messages({ en: { section: "Music" }, de: { section: "Musik" } });

export const remembered = music.preference<string>("dropbox", { version: 1, schema: str({ max: 8192 }), default: "" });
