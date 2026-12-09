import * as google from "googleapis";
import * as Events from './Events';
import {Logger} from "homebridge";
import _ from "lodash";
import {describeApiError, isRateLimited} from "./ApiError";

export abstract class Device {
    protected smartdevicemanagement: google.smartdevicemanagement_v1.Smartdevicemanagement;
    protected device: google.smartdevicemanagement_v1.Schema$GoogleHomeEnterpriseSdmV1Device;
    protected lastRefresh: number;
    protected displayName: string|null|undefined;
    protected log: Logger;
    // Allowance for the bridge's clock running ahead of Google's when comparing event timestamps.
    private static readonly EVENT_CLOCK_SKEW_MS = 60 * 1000;
    // When the traits were last fetched whole from Google, by our clock.
    private stateFetchedAt: number;
    // Google's timestamp of the event each trait was last updated from.
    private readonly traitUpdatedAt: {[trait: string]: number} = {};
    constructor(smartdevicemanagement: google.smartdevicemanagement_v1.Smartdevicemanagement,
                device: google.smartdevicemanagement_v1.Schema$GoogleHomeEnterpriseSdmV1Device,
                log: Logger) {
        this.smartdevicemanagement = smartdevicemanagement;
        this.device = device;
        this.lastRefresh = Date.now();
        const parent = <google.smartdevicemanagement_v1.Schema$GoogleHomeEnterpriseSdmV1ParentRelation|undefined>_.find(device.parentRelations, relation => relation.displayName);
        this.displayName = parent?.displayName;
        this.log = log;
        this.stateFetchedAt = Date.now();
    }

    event(event: Events.Event): void {
        this.applyTraitUpdates(event);
    };

    /**
     * Stores the trait values an event carries and returns the ones that are current. Pub/Sub
     * redelivers events late and out of order: after a bridge was down for five days, it replayed
     * that whole backlog on reconnect, and storing it set thermostats back to days-old setpoints.
     * So a value is skipped when it is older than the last full fetch of the device, which already
     * reflects it, or older than the value already stored for that trait.
     */
    protected applyTraitUpdates(event: Events.Event): {[trait: string]: unknown} {
        const traits = (event as Events.ResourceTraitEvent).resourceUpdate?.traits;
        const current: {[trait: string]: unknown} = {};
        if (!traits)
            return current;

        // An unparseable timestamp can't be ordered, so it is applied as before.
        const at = new Date(event.timestamp).getTime();
        const skipped: string[] = [];
        _.forEach(traits, (value, key) => {
            if (!Number.isNaN(at)) {
                if (at < this.stateFetchedAt - Device.EVENT_CLOCK_SKEW_MS || at < (this.traitUpdatedAt[key] ?? -Infinity)) {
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

    abstract getDisplayName() : string;

    getName(): string {
        return <string>this.device.name;
    }

    async refresh() {
        try {
            const response = await this.smartdevicemanagement.enterprises.devices.get({name: this.getName()});
            this.log.debug(`Request for device info for ${this.getDisplayName()} had value ${JSON.stringify(response.data)}`);
            this.device = response.data;
            this.lastRefresh = Date.now();
            this.stateFetchedAt = this.lastRefresh;
        } catch (error: any) {
            if (isRateLimited(error)) {
                this.log.error(`Google rate-limited the GetDevice API (HTTP 429). Device state is refreshed periodically; the cached state is used until this clears — usually within a minute.`, this.getDisplayName());
            } else {
                this.log.error(`Could not execute device GET request: ${describeApiError(error)}`, this.getDisplayName());
            }
        }
    }

    async getTrait<T>(name: string): Promise<T | null> {
        const howLongAgo: number = Date.now() - this.lastRefresh;
        //Events will update traits as necessary
        //no need to refresh more than once per day
        if (howLongAgo > 1000 * 60 * 60 * 24) {
            await this.refresh();
            this.log.debug(`Last refresh for ${this.getDisplayName()} was ${howLongAgo/1000}s, refreshing.`)
        }

        const value = this.device?.traits ? this.device?.traits[name] : null;
        //this.log.debug(`Request for trait ${name} had value ${JSON.stringify(value)}`, this.getDisplayName());
        return value;
    }

    async executeCommand<T, U>(name: string, params?: T): Promise<U | undefined> {
        this.log.debug(`Executing command ${name} with parameters ${JSON.stringify(params)}`, this.getDisplayName());
        try {
            const response = await this.smartdevicemanagement.enterprises.devices.executeCommand({
                name: this.device?.name || undefined,
                requestBody: {
                    command: name,
                    params: params
                }
            });
            this.log.debug(`Execution of command ${name} returned ${JSON.stringify(response.data.results)}`, this.getDisplayName());
            return <U>response.data.results;
        } catch (error: any) {
            if (isRateLimited(error)) {
                this.log.error(`Google rate-limited the ${name} command (HTTP 429). Too many camera commands in a short period — wait about a minute before retrying.`, this.getDisplayName());
            } else {
                this.log.error(`Could not execute device command: ${describeApiError(error)}`, this.getDisplayName());
            }
        }

        return undefined;
    }
}
