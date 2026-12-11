// Which page this is (Lesson 12). The public page on GitHub Pages is built with
// VITE_MODE=replay: it plays recorded flights and has no bridge. Anything else is live mode.
export const REPLAY = import.meta.env.VITE_MODE === "replay";
export const REPO_URL = "https://github.com/AndriyZahura/skylink";
