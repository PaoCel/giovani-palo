// Stato di home e catalogo deciso dalla prova: palo, elenco e visitatore.
export const page = { list: null, stake: null };
export const usePublishedActivities = () => page.list;
export const usePublicStake = () => page.stake;
export const useAuth = () => ({ session: null });
// La cornice pubblica monta il provider: qui il palo lo dà già la prova.
export const PublicStakeProvider = ({ children }) => children;
