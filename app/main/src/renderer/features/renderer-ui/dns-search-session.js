// @ts-check
"use strict";

/** @typedef {{name:string,TTL:number,type:number,data:string}} DnsRecord */
/** @typedef {{Name:string,Qtype:number}} DnsQuestion */
/** @typedef {{Status?:number,TC?:boolean,RD?:boolean,RA?:boolean,AD?:boolean,CD?:boolean,Server?:string,Question?:DnsQuestion[],Answer?:DnsRecord[],Authority?:DnsRecord[],Additional?:DnsRecord[]}} DnsResponse */
/** @typedef {{searchHost:string,searchType:string,error:string,status:string,flags:string[],answers:DnsRecord[],authorities:DnsRecord[],additionals:DnsRecord[],questions:DnsQuestion[],server:string,clashApi:{queryDns:(host:string,type:string)=>Promise<{data:DnsResponse}>}}} DnsView */

/** Owns the latest DNS request for one dialog lifetime. */
class DnsSearchSession {
    #generation = 0;
    reset() {
        this.#generation++;
    }
    /** @param {DnsView} view */
    clear(view) {
        view.additionals = [];
        view.authorities = [];
        view.answers = [];
        view.questions = [];
        view.status = "";
        view.flags = [];
        view.server = "";
    }
    /** @param {DnsView} view @param {DnsResponse} response */
    apply(
        view,
        { Status, TC, RD, RA, AD, CD, Server = "", Question = [], Answer = [], Authority = [], Additional = [] }
    ) {
        view.status = Status === undefined ? "" : DNS_STATUS_NAMES[Status] || "";
        view.flags = [TC ? "TC" : "", RD ? "RD" : "", RA ? "RA" : "", AD ? "AD" : "", CD ? "CD" : ""].filter(Boolean);
        view.answers = Answer;
        view.authorities = Authority;
        view.additionals = Additional;
        view.questions = Question;
        view.server = Server;
    }
    /** @param {DnsView} view @param {()=>string} requiredMessage */
    async search(view, requiredMessage) {
        const generation = ++this.#generation;
        view.error = "";
        if (!view.searchHost) {
            view.error = requiredMessage();
            this.clear(view);
            return;
        }
        try {
            const response = await view.clashApi.queryDns(view.searchHost, view.searchType);
            if (generation !== this.#generation) return;
            this.apply(view, response.data);
        } catch (error) {
            if (generation !== this.#generation) return;
            const response = error && typeof error === "object" && "response" in error ? error.response : undefined;
            const data = response && typeof response === "object" && "data" in response ? response.data : undefined;
            view.error =
                data && typeof data === "object" && "message" in data
                    ? String(data.message)
                    : error instanceof Error
                      ? error.message
                      : String(error);
            this.clear(view);
        }
    }
}
/** @type {Record<number,string>} */
const DNS_STATUS_NAMES = {
    0: "NOERROR",
    1: "FORMERR",
    2: "SERVFAIL",
    3: "NXDOMAIN",
    4: "NOTIMP",
    5: "REFUSED",
    6: "YXDOMAIN",
    7: "YXRRSET",
    8: "NXRRSET",
    9: "NOTAUTH",
    10: "NOTZONE",
    11: "DSOTYPENI",
    16: "BADVERS",
    17: "BADKEY",
    18: "BADTIME",
    19: "BADMODE",
    20: "BADNAME",
    21: "BADALG",
    22: "BADTRUNC"
};
module.exports = { DnsSearchSession };
