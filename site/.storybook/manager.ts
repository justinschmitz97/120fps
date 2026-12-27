import { addons } from "storybook/manager-api";
import { create } from "storybook/theming";

addons.setConfig({ theme: create({ base: "dark", brandTitle: "120fps", appBg: "#000", appContentBg: "#181818" }) });
