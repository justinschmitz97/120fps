import { Component } from "@angular/core";
import { Slow } from "./Slow";

@Component({ selector: "app-root", standalone: true, imports: [Slow], template: `<app-slow [prices]="[1, 2]" />` })
export class App {}
