import { APP_INITIALIZER } from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import { App } from "./app/app";

const start = { provide: APP_INITIALIZER, multi: true, useValue: () => new Promise(() => {}) };
bootstrapApplication(App, { providers: [start, { provide: "currency", useValue: "EUR" }] });
