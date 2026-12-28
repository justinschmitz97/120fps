import { LitElement, html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { total } from "../lib/total";

@customElement("slow-total")
export class SlowTotal extends LitElement {
  @property({ type: Array }) prices: number[] = [];

  render() {
    return html`<p>${total(this.prices)}</p>`;
  }
}
