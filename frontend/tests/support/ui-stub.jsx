// What the page imports from @serenedb/ui, without the kit: the header's
// identity and switcher render nothing and the theme stays dark. Lets a test
// build the page whether or not the kit submodule is checked out.
export function ThemeProvider({ children }) {
  return children;
}

export function useTheme() {
  return { theme: 'dark', setTheme: () => {} };
}

export function findService() {
  return undefined;
}

export function GithubIcon() {
  return null;
}

export function SereneLogo() {
  return null;
}

export function ServiceSwitcher() {
  return null;
}
