/**
 * Thin REST client for the LocalGov.jp public API.
 *
 * The MCP server is a translation layer: each tool maps to one or two
 * REST calls, then re-shapes the response for an LLM-friendly return.
 *
 * Base URL is configurable via env LOCALGOV_API_BASE (default: production).
 * For testing against a local wrangler dev server, export
 *   LOCALGOV_API_BASE=http://127.0.0.1:8787
 * before launching the MCP server.
 */

const DEFAULT_BASE = 'https://localgov.jp'
const UA = '@localgov-jp/mcp-server/0.1'

export class LocalGovApi {
  readonly base: string
  constructor (base: string = process.env.LOCALGOV_API_BASE ?? DEFAULT_BASE) {
    this.base = base.replace(/\/$/, '')
  }

  private async get<T> (path: string, params?: Record<string, string | number | undefined>): Promise<T> {
    const u = new URL(this.base + path)
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v == null || v === '') continue
        u.searchParams.set(k, String(v))
      }
    }
    const res = await fetch(u, { headers: { 'User-Agent': UA, Accept: 'application/json' } })
    if (!res.ok) throw new Error(`GET ${u.pathname} → HTTP ${res.status}`)
    return await res.json() as T
  }

  async searchGrants (q: {
    keyword?: string; prefecture?: string; municipality_code?: string;
    category?: string; min_amount?: number; open_only?: boolean;
    sort?: 'relevance' | 'deadline_asc' | 'amount_desc' | 'newest';
    limit?: number; offset?: number
  }) {
    return this.get<{ total: number; items: any[] }>('/api/grants/search', {
      keyword: q.keyword,
      prefecture: q.prefecture,
      municipality_code: q.municipality_code,
      category: q.category,
      min_amount: q.min_amount,
      open_only: q.open_only ? 'true' : undefined,
      sort: q.sort,
      limit: q.limit,
      offset: q.offset
    })
  }

  async getGrant (id: string) {
    return this.get<any>(`/api/grants/${encodeURIComponent(id)}`)
  }

  async getMunicipalityGrants (code: string, limit?: number) {
    return this.get<any>(`/api/local/${encodeURIComponent(code)}/grants`, { limit })
  }

  /** Fetch paid graph route. The MCP server itself does NOT pay — it is meant
   *  to be invoked from inside an x402-aware agent runtime that wraps the
   *  MCP transport. We expose this as a passthrough so callers see the 402
   *  response directly when payment is required. */
  async getRelatedRaw (id: string) {
    const u = new URL(this.base + `/api/graph/related/${encodeURIComponent(id)}`)
    const res = await fetch(u, { headers: { 'User-Agent': UA, Accept: 'application/json' } })
    return { status: res.status, body: await res.json() as any, headers: Object.fromEntries(res.headers.entries()) }
  }

  async getCitationPubkey () {
    return this.get<{ alg: string; pubkey: string; issuer: string }>('/.well-known/citation-pubkey')
  }

  // ─── /auctions module — separate, brand-isolated section ─────────────
  // These methods MUST NOT JOIN with grants in a single response.

  async searchAuctions (q: {
    keyword?: string; prefecture?: string; court_code?: string;
    property_type?: 'land' | 'detached_house' | 'apartment' | 'other';
    status?: 'active' | 'sold' | 'withdrawn' | 'postponed';
    min_price?: number; max_price?: number; bid_period_only?: boolean;
    sort?: 'opening_date_asc' | 'price_asc' | 'price_desc' | 'newest';
    limit?: number; offset?: number
  }) {
    return this.get<{ total: number; items: any[] }>('/api/auctions/search', {
      keyword: q.keyword,
      prefecture: q.prefecture,
      court_code: q.court_code,
      property_type: q.property_type,
      status: q.status,
      min_price: q.min_price,
      max_price: q.max_price,
      bid_period_only: q.bid_period_only ? 'true' : undefined,
      sort: q.sort,
      limit: q.limit,
      offset: q.offset
    })
  }

  async getAuction (case_id: string) {
    return this.get<any>(`/api/auctions/${encodeURIComponent(case_id)}`)
  }

  async listUpcomingAuctions (days_ahead?: number, limit?: number) {
    return this.get<{ total: number; items: any[] }>('/api/auctions/upcoming', {
      days_ahead,
      limit
    })
  }

  async getCourt (court_code: string) {
    return this.get<any>(`/api/auctions/courts/${encodeURIComponent(court_code)}`)
  }

  async getAuctionsCoverage () {
    return this.get<any>('/.well-known/coverage-auctions.json')
  }
}
