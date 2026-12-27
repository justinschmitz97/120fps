import { CurrencyPipe } from "@angular/common";
import { Component, inject } from "@angular/core";
import { RouterLink } from "@angular/router";
import { environment } from "../environment";
import { CURRENCY } from "./app.config";

@Component({
  selector: "app-fast",
  imports: [CurrencyPipe, RouterLink],
  template: `<a routerLink="/">{{ 2 | currency: currency }} {{ name }}</a>`,
  styles: `
    @use "theme";

    a {
      color: theme.$accent;
    }
  `,
})
export class Fast {
  readonly currency = inject(CURRENCY);
  readonly name = environment.name;
}
