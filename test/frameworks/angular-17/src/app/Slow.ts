import { Component, Input } from "@angular/core";
import { total } from "./total";

@Component({ selector: "app-slow", standalone: true, template: `<p>{{ prices.length }} prices, {{ sum }}</p>` })
export class Slow {
  @Input({ required: true }) prices!: number[];
  readonly sum = total([1, 2, 3]);
}
