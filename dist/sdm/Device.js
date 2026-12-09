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
        // Google's timestamp of the event each trait was last updated from.
        this.traitUpdatedAt = {};
        this.smartdevicemanagement = smartdevicemanagement;
        this.device = device;
        this.lastRefresh = Date.now();
        const parent = lodash_1.default.find(device.parentRelations, relation => relation.displayName);
        this.displayName = parent === null || parent === void 0 ? void 0 : parent.displayName;
        this.log = log;
        this.stateFetchedAt = Date.now();
    }
    event(event) {
        this.applyTraitUpdates(event);
    }
    ;
    /**
     * Stores the trait values an event carries and returns the ones that are current. Pub/Sub
     * redelivers events late and out of order: after a bridge was down for five days, it replayed
     * that whole backlog on reconnect, and storing it set thermostats back to days-old setpoints.
     * So a value is skipped when it is older than the last full fetch of the device, which already
     * reflects it, or older than the value already stored for that trait.
     */
    applyTraitUpdates(event) {
        var _a;
        const traits = (_a = event.resourceUpdate) === null || _a === void 0 ? void 0 : _a.traits;
        const current = {};
        if (!traits)
            return current;
        // An unparseable timestamp can't be ordered, so it is applied as before.
        const at = new Date(event.timestamp).getTime();
        const skipped = [];
        lodash_1.default.forEach(traits, (value, key) => {
            var _a;
            if (!Number.isNaN(at)) {
                if (at < this.stateFetchedAt - Device.EVENT_CLOCK_SKEW_MS || at < ((_a = this.traitUpdatedAt[key]) !== null && _a !== void 0 ? _a : -Infinity)) {
                    skipped.push(key);
                    return;
                }
                this.traitUpdatedAt[key] = at;
            }
            if (this.device.traits && this.device.traits[key])
                this.device.traits[key] = value;
            current[key] = value;
        });
        if (skipped.length)
            this.log.debug(`Ignoring out-of-date ${skipped.join(', ')} from an event at ${event.timestamp}.`, this.getDisplayName());
        return current;
    }
    getName() {
        return this.device.name;
    }
    async refresh() {
        try {
            const response = await this.smartdevicemanagement.enterprises.devices.get({ name: this.getName() });
            this.log.debug(`Request for device info for ${this.getDisplayName()} had value ${JSON.stringify(response.data)}`);
            this.device = response.data;
            this.lastRefresh = Date.now();
            this.stateFetchedAt = this.lastRefresh;
        }
        catch (error) {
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
        //Events will update traits as necessary
        //no need to refresh more than once per day
        if (howLongAgo > 1000 * 60 * 60 * 24) {
            await this.refresh();
            this.log.debug(`Last refresh for ${this.getDisplayName()} was ${howLongAgo / 1000}s, refreshing.`);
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
// Allowance for the bridge's clock running ahead of Google's when comparing event timestamps.
Device.EVENT_CLOCK_SKEW_MS = 60 * 1000;
//# sourceMappingURL=Device.js.map