import type {
    Component,
    ComponentOptionsWithArrayProps,
    ComponentOptionsWithObjectProps,
    ComponentOptionsWithoutProps,
    ComputedOptions,
    ComponentPublicInstance,
    ExtractPropTypes,
    MethodOptions,
    RenderFunction
} from "vue";

// Overloads preserve Vue's contextual this for both page and prop-based options.
export interface DefineComponent {
    <K extends string, B, D, C extends ComputedOptions, M extends MethodOptions>(
        options: ComponentOptionsWithArrayProps<K, B, D, C, M>,
        render: (
            this: ComponentPublicInstance<Readonly<Partial<Record<K, unknown>>>, B, D, C, M>
        ) => ReturnType<RenderFunction>,
        scopeId?: string
    ): Component;
    <P, B, D, C extends ComputedOptions, M extends MethodOptions>(
        options: ComponentOptionsWithObjectProps<P, B, D, C, M>,
        render: (
            this: ComponentPublicInstance<Readonly<ExtractPropTypes<P>>, B, D, C, M>
        ) => ReturnType<RenderFunction>,
        scopeId?: string
    ): Component;
    <B, D, C extends ComputedOptions, M extends MethodOptions>(
        options: ComponentOptionsWithoutProps<{}, B, D, C, M>,
        render: (this: ComponentPublicInstance<{}, B, D, C, M>) => ReturnType<RenderFunction>,
        scopeId?: string
    ): Component;
}

// Pages receive the same render adapter from the composition entry. The component
// supplies the render function's instance type, including its props and methods.
export type PageFactory = <T extends Component>(
    options: T,
    render: (this: import("vue").ComponentInstance<T>) => import("vue").VNodeChild,
    scopeId?: string
) => Component;
export interface PageBase {
    defineComponent: PageFactory;
    getLanguage: () => import("../../../shared/core/i18n/language").TranslationClient;
}
