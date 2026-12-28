import { CurrencyPipe } from "@angular/common";
import { NgModule } from "@angular/core";
import { RouterLink } from "@angular/router";
import { Fast } from "./Fast";

@NgModule({ declarations: [Fast], imports: [CurrencyPipe, RouterLink] })
export class FastModule {}
