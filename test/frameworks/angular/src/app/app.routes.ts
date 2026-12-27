import type { Routes } from "@angular/router";

export const routes: Routes = [{ path: "", loadComponent: () => import("./Fast").then(({ Fast }) => Fast) }];
