export const PAGE_SIZE = 50;

export interface Page {
  page: number;
}

export interface PageResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export function pageOffset(page: Page): number {
  const pageNumber = Math.max(1, Math.floor(page.page));
  return (pageNumber - 1) * PAGE_SIZE;
}
