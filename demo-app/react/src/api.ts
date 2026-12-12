export type Product = { name: string; price: number };
export type Order = { id: number; item: string; total: number };
export type CheckoutData = { key: string; count: number; item: Product };
export type Bootstrap = { fixed: boolean; products: Product[]; checkout: CheckoutData | null };

export async function readJson<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

export function searchProducts(query: string, signal?: AbortSignal) {
  return readJson<{ query: string; products: Product[] }>(
    `/api/search?q=${encodeURIComponent(query)}`, { signal },
  );
}
