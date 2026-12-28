// @ts-check
"use strict";

const { HomeNetworkController } = require("./network-controller");
const { SsidStrategyPolicy } = require("./ssid-strategy-policy");

/** @typedef {import("./network-controller").NetworkDependencies} NetworkDependencies */
/**
 * @typedef {object} NetworkHome
 * @property {string} serviceOperation
 * @property {string} proxyOperation
 * @property {boolean} isUserDNSChanged
 * @property {string[] | null} userDNS
 * @property {boolean} isSystemProxyOn
 * @property {string} detectedInterfaceName
 * @property {import("./network-controller").NetworkSettings} settings
 * @property {Record<string, unknown>} confData
 * @property {(payload: {ssid: string}) => void} setMatchedSSID
 * @property {(payload: {isMixin: boolean}) => void} changeIsMixinEnable
 * @property {(payload: {isTun: boolean}) => void} changeIsTunEnable
 * @property {(payload: {isOn: boolean}) => void} setIsSystemProxyOn
 * @property {(payload: {interfaceName: string}) => void} setDetectedInterfaceName
 * @property {(enabled: boolean, configuration: Record<string, unknown>) => Promise<boolean>} $setSystemProxy
 */
/**
 * @typedef {object} NetworkAdapterDependencies
 * @property {import("./ssid-strategy-policy").SsidStrategyDependencies["yaml"]} yaml
 * @property {{get: (key: string) => unknown}} cache
 * @property {{IS_MIXIN: string, IS_TUN: string, SYSTEM_PROXY: string}} keys
 * @property {NetworkDependencies["native"]["interfaces"]} getWlanInterfaces
 * @property {NetworkDependencies["native"]["detectInterface"]} detectInterface
 * @property {NetworkDependencies["native"]["dns"]} restoreDns
 * @property {()=>boolean} hasDnsChange
 * @property {() => boolean} isMacOS
 * @property {{debounce: NetworkDependencies["platform"]["debounce"]}} lodash
 * @property {{warn: (message: string) => void}} logger
 */

/** @param {NetworkHome} home @param {NetworkAdapterDependencies} dependencies */
function createHomeNetwork(
    home,
    { yaml, cache, keys, getWlanInterfaces, detectInterface, restoreDns, hasDnsChange, isMacOS, lodash, logger }
) {
    const policy = new SsidStrategyPolicy({ yaml });
    return new HomeNetworkController({
        state: {
            read: () => ({
                busy: !!(home.serviceOperation || home.proxyOperation),
                serviceBusy: !!home.serviceOperation,
                dnsChanged: home.isUserDNSChanged || hasDnsChange(),
                userDns: home.userDNS,
                proxyOn: home.isSystemProxyOn,
                detectedInterface: home.detectedInterfaceName,
                settings: home.settings
            }),
            matched: (ssid) => home.setMatchedSSID({ ssid }),
            mixin: (isMixin) => home.changeIsMixinEnable({ isMixin }),
            tun: (isTun) => home.changeIsTunEnable({ isTun }),
            proxy: (isOn) => home.setIsSystemProxyOn({ isOn }),
            interface: (interfaceName) => home.setDetectedInterfaceName({ interfaceName })
        },
        native: {
            interfaces: getWlanInterfaces,
            detectInterface,
            proxy: (enabled) => home.$setSystemProxy(enabled, home.confData),
            dns: restoreDns
        },
        strategy: {
            parse: (source) => policy.parse(source),
            defaults: () => ({
                mixin: cache.get(keys.IS_MIXIN) === true,
                tun: cache.get(keys.IS_TUN) === true,
                system: cache.get(keys.SYSTEM_PROXY) === true
            })
        },
        platform: { isMac: isMacOS, debounce: (action, milliseconds) => lodash.debounce(action, milliseconds) },
        reportFailure: (operation) => logger.warn(`Could not restore ${operation} network settings`)
    });
}

module.exports = { createHomeNetwork };
