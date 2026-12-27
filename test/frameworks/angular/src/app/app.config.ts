import { InjectionToken, type ApplicationConfig } from "@angular/core";
import { provideRouter } from "@angular/router";
import { routes } from "./app.routes";

export const CURRENCY = new InjectionToken<string>("currency");

export const config: ApplicationConfig = {
  providers: [provideRouter(routes), { provide: CURRENCY, useValue: "EUR" }],
};
