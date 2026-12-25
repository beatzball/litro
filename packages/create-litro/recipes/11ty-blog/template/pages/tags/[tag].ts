import { html } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { LitroPage } from '@beatzball/litro/runtime';
import { definePageData } from '@beatzball/litro';
import { getPosts, getTags } from 'litro:content';
import { toSummary, type PostSummary } from '../../src/post-summary.js';
import '../../src/components/litro-footer.js';

export interface TagData {
  tag: string;
  posts: PostSummary[];
}

function toDate(d: Date | string): Date { return d instanceof Date ? d : new Date(d as string); }

export const pageData = definePageData(async (event) => {
  const tag = event.context.params?.tag ?? '';
  const posts = await getPosts({ tag });
  return { tag, posts: posts.map(toSummary) } satisfies TagData;
});

export async function generateRoutes(): Promise<string[]> {
  const tags = await getTags();
  return tags.map(tag => `/tags/${tag}`);
}

@customElement('page-tags-tag')
export class TagPage extends LitroPage {
  @state() declare serverData: TagData | null;

  render() {
    const { tag = '', posts = [] } = this.serverData ?? {};
    // TEMPLATE NOTE — the note below was an HTML comment in the template. An
    // HTML comment is served to every reader, so the prose lives here, named by
    // the element it belongs to.
    //
    // <litro-footer recipe="{{recipe}}"></litro-footer>
    //     Credit line. Delete this element if you would rather not carry it.
    return html`
      <main>
        <h1>Posts tagged: #${tag}</h1>
        <ul>
          ${posts.map(post => html`
            <li>
              <a href="${post.url}">${post.title}</a>
              <time datetime="${toDate(post.date).toISOString()}">${toDate(post.date).toLocaleDateString(undefined, { timeZone: 'UTC' })}</time>
            </li>
          `)}
        </ul>
        <p>
          <a href="/blog">← All Posts</a>
          &nbsp;|&nbsp;
          <a href="/">← Home</a>
        </p>
      </main>
      <litro-footer recipe="{{recipe}}"></litro-footer>
    `;
  }
}

export default TagPage;
