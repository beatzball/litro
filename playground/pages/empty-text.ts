import { LitElement, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';

@customElement('empty-text-slot')
export class EmptyTextSlot extends LitElement {
  override render() {
    return html`<slot>default content</slot>`;
  }
}

/** Text bindings that are empty on the server and get a value later (issue 387). */
@customElement('page-empty-text')
export class EmptyTextPage extends LitElement {
  @state() private value = '';

  override render() {
    const v = this.value;
    const button = (label: string, value: string) =>
      html`<button @click=${() => { this.value = value; }}>${label}</button>`;
    return html`
      ${button('Fill', 'filled')} ${button('Change', 'changed')} ${button('Empty', '')}
      <p id="string">${v}</p>
      <p id="null">${v || null}</p>
      <p id="undefined">${v || undefined}</p>
      <p id="nothing">${v || nothing}</p>
      <p id="between">[${v}]</p>
      <p id="attribute" title=${v}>${v}</p>
      <div>${html`<p id="nested">${v}</p>`}</div>
      <ul>${['a', 'b'].map((name) => html`<li id="item-${name}">${name}${v}</li>`)}</ul>
      <p id="list">${[v, v]}</p>
      <empty-text-slot id="slot">${v}</empty-text-slot>
      <p id="always">always</p>
    `;
  }
}

export default EmptyTextPage;
