// @ts-check
"use strict";
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
/** @typedef {import('../../../shared/features/profiles/profiles-repository').ProfileList} ProfileList */
/** @typedef {import('../../core/native/authorized-ipc').MainIpcEvent & {sender:import('../../core/native/dashboard-document-lifetime').DocumentOwner & {mainFrame:unknown}}} RepositoryEvent */
/** @typedef {import('../../../shared/features/profiles/profiles-repository').PreviousSelection} PreviousSelection */
/** @typedef {{home:string,profilesPath:string,time:string,profiles:ProfileList,previous?:PreviousSelection,createDefault?:boolean}} RepositoryRequest */
/**
 * @typedef {{getMainWindow:()=>{webContents:RepositoryEvent['sender']}|null|undefined,
 * fs:Pick<typeof import('node:fs'),'promises'>,directories:import('../../core/storage/repository-directories').RepositoryDirectories,
 * profiles:{loadAsync:(folder:string)=>Promise<ProfileList>,saveAsync:(folder:string,
 * profiles:ProfileList,previous?:PreviousSelection)=>Promise<unknown>,removeAsync:(folder:string,time:string)=>Promise<ProfileList>,
 * initialize:(folder:string,createDefault?:(()=>Promise<string>))=>Promise<ProfileList>},
 * onMutationAccepted:()=>void}} ProfilesServiceDependencies
 */

/** Owns index admission, default creation and the configured profile root. */
class ProfilesRepositoryService {
    /** @type {WeakMap<RepositoryEvent['sender'],DashboardDocumentLifetime>} */ #documents = new WeakMap();
    /** @param {ProfilesServiceDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {RepositoryEvent} event @param {string} operation @param {RepositoryRequest} request */
    async execute(event, operation, request) {
        const { getMainWindow, directories, profiles, fs, onMutationAccepted } = this.dependencies;
        const owner = getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame)
            throw Error("Invalid repository sender");
        if (!["initialize", "load", "save", "remove"].includes(operation))
            throw Error("Unsupported profiles repository operation");
        // Invalidate cleanup before asynchronous authorization can delay a writer.
        if (operation !== "load") onMutationAccepted();
        let document = this.#documents.get(owner);
        if (!document) {
            document = new DashboardDocumentLifetime(owner, () => undefined);
            this.#documents.set(owner, document);
        }
        const generation = document.generation,
            frame = owner.mainFrame;
        const home = await directories.home(request.home);
        const folder = await directories.profiles(home, request.profilesPath);
        if (getMainWindow()?.webContents !== owner || owner.mainFrame !== frame || document.generation !== generation)
            throw Error("Profile repository document was replaced");
        if (operation === "save") return profiles.saveAsync(folder, request.profiles, request.previous);
        if (operation === "remove") return profiles.removeAsync(folder, request.time);
        if (operation === "load") return profiles.loadAsync(folder);
        return profiles.initialize(
            folder,
            request.createDefault === true
                ? async () => fs.promises.readFile(await directories.localFile(home, "config.yaml"), "utf8")
                : undefined
        );
    }
}
module.exports = { ProfilesRepositoryService };
