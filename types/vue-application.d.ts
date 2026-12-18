import "vue";
import "vue-router";
import type { Store } from "vuex";
import type { createAppState } from "../app/main/src/renderer/features/application-state/state";
import type { createClashApi } from "../app/main/src/shared/core/network/clash-api";

type AppState = ReturnType<typeof createAppState>;
type Check = { key: string; value: boolean };
interface ChoiceDialog {
    items: string[];
    title?: string;
    message?: string;
    html?: string;
    itemStyles?: import("vue").CSSProperties[];
    reactions?: Record<string, number>;
    reactionClick?: () => void;
    subSelectItems?: string[];
    subSelectTitle?: string;
    choiceItems?: string[];
    choiceTitle?: string;
    bounded?: boolean;
    isLastDifferent?: boolean;
}
import type { ScriptTestView } from "../app/main/src/renderer/features/renderer-ui/script-test-session";
import type { DnsView } from "../app/main/src/renderer/features/renderer-ui/dns-search-session";

declare module "vue" {
    interface ComponentCustomProperties {
        $removeEmoji(value: string): string;
        $alert(options: { title?: string; content: string; isShowErrorBtn?: boolean }): Promise<unknown>;
        $select(options: ChoiceDialog & { checkList: Check[] }): Promise<[number, Check[]]>;
        $select(options: ChoiceDialog): Promise<[number, number]>;
        $code(options: {
            code: string;
            language?: string;
            readOnly?: boolean;
            fontSize?: number;
        }): Promise<{ code: string }>;
        $diff(options: { base: string; change: string }): Promise<string>;
        $toast(options: { content: string; hint?: string; timeout?: number }): void;
        $script(): Promise<unknown>;
        $dns(): Promise<unknown>;
        $menu(
            items: { text?: string; icon?: string; hide?: boolean; disabled?: boolean; click?: () => unknown }[],
            options: { clientX: number; clientY: number }
        ): void;
        $input(options: {
            data: {
                key: string;
                name?: string;
                value?: string | number;
                placeholder?: string;
                required?: boolean;
                validate?: (value: string) => string;
            }[];
            title?: string;
            hint?: string;
            confirmText?: string;
            submitOnEnter?: boolean;
        }): Promise<Record<string, string>>;
        $store: Store<{ app: AppState }>;
        theme: string;
        settings: AppState["settings"];
        clashPath: string;
        isWindows: boolean;
        isMacOS: boolean;
        isLinux: boolean;
        reloadElectron(): Promise<void>;
        flushSettings(): Promise<void>;
        clashApi: ReturnType<typeof createClashApi> & DnsView["clashApi"] & ScriptTestView["clashApi"];
    }
}
