declare module "*.template.html" {
    import type { RenderFunction } from "vue";
    export const render: RenderFunction;
}
