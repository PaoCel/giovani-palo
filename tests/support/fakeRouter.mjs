// react-router-dom per il provider del palo fuori dal browser. L'indirizzo lo
// decide la prova; di base la home, senza parametri.
export const route = { pathname: "/", search: "" };
export const useLocation = () => ({ pathname: route.pathname });
export const useSearchParams = () => [new URLSearchParams(route.search), () => {}];
