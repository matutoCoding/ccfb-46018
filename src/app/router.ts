// 哈希路由：#/ 项目列表；#/project/:id/<page>；#/project/:id/card/:blockId

export type PageName = 'import' | 'scale' | 'cut' | 'cast' | 'assembly';
const PAGE_NAMES: readonly PageName[] = ['import', 'scale', 'cut', 'cast', 'assembly'];

export type Route =
  | { name: 'projects' }
  | { name: 'page'; page: PageName; id: string }
  | { name: 'card'; id: string; blockId: number };

export function parseHash(hash: string): Route {
  const h = hash.replace(/^#/, '') || '/';
  const parts = h.split('/').filter(Boolean);
  if (parts.length === 0) return { name: 'projects' };
  if (parts[0] === 'project' && parts.length >= 2) {
    const id = decodeURIComponent(parts[1]);
    const sub = parts[2];
    if (sub === 'card' && parts[3]) return { name: 'card', id, blockId: parseInt(parts[3], 10) };
    if (sub && (PAGE_NAMES as readonly string[]).includes(sub)) {
      return { name: 'page', page: sub as PageName, id };
    }
    return { name: 'page', page: 'import', id };
  }
  return { name: 'projects' };
}

export const nav = {
  projects: () => '#/',
  import: (id: string) => `#/project/${id}/import`,
  scale: (id: string) => `#/project/${id}/scale`,
  cut: (id: string) => `#/project/${id}/cut`,
  cast: (id: string) => `#/project/${id}/cast`,
  assembly: (id: string) => `#/project/${id}/assembly`,
  card: (id: string, blockId: number) => `#/project/${id}/card/${blockId}`
};

export function currentPage(route: Route): PageName | null {
  return route.name === 'page' ? route.page : route.name === 'card' ? 'cast' : null;
}
