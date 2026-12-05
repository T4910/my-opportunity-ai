/** Light/dark toggle. The first paint is handled by THEME_BOOT_SCRIPT. */
const KEY = "opportunitist.theme";

export type Theme = "light" | "dark";

export const THEME_BOOT_SCRIPT = `(function(){try{var t=localStorage.getItem("${KEY}");if(t!=="light"&&t!=="dark"){t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}document.documentElement.dataset.theme=t;var l=new URLSearchParams(location.search).get("look")||localStorage.getItem("opportunitist.look");if(l)document.documentElement.dataset.look=l}catch(e){document.documentElement.dataset.theme="light"}})();`;

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function setTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // ignore: the choice just won't persist
  }
}
