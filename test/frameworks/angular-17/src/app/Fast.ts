import { Component, Inject } from "@angular/core";

@Component({ selector: "app-fast", template: `<a routerLink="/">{{ 2 | currency: code }}</a>` })
export class Fast {
  constructor(@Inject("currency") readonly code: string) {}
}
