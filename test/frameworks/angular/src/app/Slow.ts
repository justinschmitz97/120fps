import { Component, input } from "@angular/core";
import { total } from "./total";

@Component({ selector: "app-slow", templateUrl: "./Slow.html" })
export class Slow {
  readonly prices = input.required<number[]>();
  readonly sum = total([1, 2, 3]);
}
