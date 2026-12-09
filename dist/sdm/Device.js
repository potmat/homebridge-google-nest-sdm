"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Device = void 0;
const lodash_1 = __importDefault(require("lodash"));
const ApiError_1 = require("./ApiError");
class Device {
    constructor(smartdevicemanagement, device, log) {
        this.smartdevicemanagement = smartdevicemanagement;
        this.device = device;
        this.lastRefresh = Date.now();
        const parent = lodash_1.default.find(device.parentRelations, relation => relation.displayName);
        this.displayName = parent === null || parent === void 0 ? void 0 : parent.displayName;
        this.log = log;
    }
    event(event) {
        if (event.resourceUpdate && event.resourceUpdate.traits) {
            const traitEvent = event;
            lodash_1.default.forEach(traitEvent.resourceUpdate.traits, (value, key) => {
                if (this.device.traits && this.device.traits[key])
                    this.device.traits[key] = value;
            });
        }
    }
    ;
    getName() {
        return this.device.name;
    }
    async refresh() {
        try {
            const response = await this.smartdevicemanagement.enterprises.devices.get({ name: this.getName() });
            this.log.debug(`Request for device info for ${this.getDisplayName()} had value ${JSON.stringify(response.data)}`);
            this.device = response.data;
            this.lastRefresh = Date.now();
        }
        catch (error) {
            // Try again in a few minutes rather than on the very next read, which would hit an API
            // that is already refusing (often with a 429) once for every characteristic HomeKit reads.
            this.lastRefresh = Date.now() - Device.REFRESH_INTERVAL_MS + Device.REFRESH_RETRY_MS;
            if ((0, ApiError_1.isRateLimited)(error)) {
                this.log.error(`Google rate-limited the GetDevice API (HTTP 429). Device state is refreshed periodically; the cached state is used until this clears — usually within a minute.`, this.getDisplayName());
            }
            else {
                this.log.error(`Could not execute device GET request: ${(0, ApiError_1.describeApiError)(error)}`, this.getDisplayName());
            }
        }
    }
    async getTrait(name) {
        var _a, _b;
        const howLongAgo = Date.now() - this.lastRefresh;
        // Events keep the traits current, so a full refresh is only a once-a-day safety net. It runs
        // in the background: the cached traits are answered at once, because HomeKit reads arrive in
        // bursts and each one waiting on Google made them slow. One refresh is shared by every read
        // that finds it due; before, each read started its own and the burst drew 429s.
        if (howLongAgo > Device.REFRESH_INTERVAL_MS && !this.refreshing) {
            this.log.debug(`Last refresh for ${this.getDisplayName()} was ${howLongAgo / 1000}s, refreshing.`);
            this.refreshing = this.refresh().finally(() => this.refreshing = undefined);
        }
        const value = ((_a = this.device) === null || _a === void 0 ? void 0 : _a.traits) ? (_b = this.device) === null || _b === void 0 ? void 0 : _b.traits[name] : null;
        //this.log.debug(`Request for trait ${name} had value ${JSON.stringify(value)}`, this.getDisplayName());
        return value;
    }
    async executeCommand(name, params) {
        var _a;
        this.log.debug(`Executing command ${name} with parameters ${JSON.stringify(params)}`, this.getDisplayName());
        try {
            const response = await this.smartdevicemanagement.enterprises.devices.executeCommand({
                name: ((_a = this.device) === null || _a === void 0 ? void 0 : _a.name) || undefined,
                requestBody: {
                    command: name,
                    params: params
                }
            });
            this.log.debug(`Execution of command ${name} returned ${JSON.stringify(response.data.results)}`, this.getDisplayName());
            return response.data.results;
        }
        catch (error) {
            if ((0, ApiError_1.isRateLimited)(error)) {
                this.log.error(`Google rate-limited the ${name} command (HTTP 429). Too many camera commands in a short period — wait about a minute before retrying.`, this.getDisplayName());
            }
            else {
                this.log.error(`Could not execute device command: ${(0, ApiError_1.describeApiError)(error)}`, this.getDisplayName());
            }
        }
        return undefined;
    }
}
exports.Device = Device;
Device.REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
Device.REFRESH_RETRY_MS = 5 * 60 * 1000;
//# sourceMappingURL=Device.js.map