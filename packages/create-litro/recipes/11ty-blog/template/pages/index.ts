import { html } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { LitroPage } from '@beatzball/litro/runtime';
import { definePageData } from '@beatzball/litro';
import { getPosts, getGlobalData } from 'litro:content';
import { toSummary, type PostSummary } from '../src/post-summary.js';
import '../src/components/litro-footer.js';

export interface HomeData {
  recentPosts: PostSummary[];
  siteTitle: string;
  siteDescription: string;
}

function toDate(d: Date | string): Date { return d instanceof Date ? d : new Date(d as string); }

export const pageData = definePageData(async (_event) => {
  const [recentPosts, metadata] = await Promise.all([
    getPosts({ limit: 5 }),
    getGlobalData(),
  ]);
  return {
    recentPosts: recentPosts.map(toSummary),
    siteTitle: String(metadata.title ?? '{{projectName}}'),
    siteDescription: String(metadata.description ?? ''),
  } satisfies HomeData;
});

@customElement('page-home')
export class HomePage extends LitroPage {
  @state() declare serverData: HomeData | null;

  render() {
    const { recentPosts = [], siteTitle = '{{projectName}}', siteDescription = '' } = this.serverData ?? {};
    // TEMPLATE NOTE — the note below was an HTML comment in the template. An
    // HTML comment is served to every reader, so the prose lives here, named by
    // the element it belongs to.
    //
    // <litro-footer recipe="{{recipe}}"></litro-footer>
    //     Credit line. Delete this element if you would rather not carry it.
    return html`
      <main>
        <header>
          <h1>${siteTitle}</h1>
          ${siteDescription ? html`<p>${siteDescription}</p>` : ''}
        </header>
        <section>
          <h2>Recent Posts</h2>
          <ul>
            ${recentPosts.map(post => html`
              <li>
                <a href="${post.url}">${post.title}</a>
                <time datetime="${toDate(post.date).toISOString()}">${toDate(post.date).toLocaleDateString(undefined, { timeZone: 'UTC' })}</time>
                ${post.description ? html`<p>${post.description}</p>` : ''}
              </li>
            `)}
          </ul>
          <p><a href="/blog">All Posts →</a></p>
        </section>
      </main>
      <litro-footer recipe="{{recipe}}"></litro-footer>
    `;
  }
}

export default HomePage;
