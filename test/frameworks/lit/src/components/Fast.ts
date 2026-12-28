import { LitElement, html } from "lit";
import { customElement, property } from "lit/decorators.js";

@customElement("fast-text")
export class FastText extends LitElement {
  @property() text = "Fast";

  render() {
    return html`<p>${this.text}</p>`;
  }
}
