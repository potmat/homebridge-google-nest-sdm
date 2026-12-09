import * as google from "googleapis";
import * as Events from './Events';
import {Logger} from "homebridge";
import _ from "lodash";
import {describeApiError, isRateLimited} from "./ApiError";

export abstract class Device {
    protected smartdevicemanagement: google.smartdevicemanagement_v1.Smartdevicemanagement;
    protected device: google.smartdevicemanagement_v1.Schema$GoogleHomeEnterpriseSdmV1Device;
    protected lastRefresh: number;
    private refreshing: Promise<void> | undefined;
    private static readonly REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
    private static readonly REFRESH_RETRY_MS = 5 * 60 * 1000;
    protected displayName: string|null|undefined;
    protected log: Logger;
    constructor(smartdevicemanagement: google.smartdevicemanagement_v1.Smartdevicemanagement,
                device: google.smartdevicemanagement_v1.Schema$GoogleHomeEnterpriseSdmV1Device,
                log: Logger) {
        this.smartdevicemanagement = smartdevicemanagement;
        this.device = device;
        this.lastRefresh = Date.now();
        const parent = <google.smartdevicemanagement_v1.Schema$GoogleHomeEnterpriseSdmV1ParentRelation|undefined>_.find(device.parentRelations, relation => relation.displayName);
        this.displayName = parent?.displayName;
        this.log = log;
    }

    event(event: Events.Event): void {
        if ((event as any).resourceUpdate && (event as any).resourceUpdate.traits) {
            const traitEvent = event as Events.ResourceTraitEvent;
            _.forEach(traitEvent.resourceUpdate.traits, (value, key) => {
                if (this.device.traits && this.device.traits[key])
                    this.device.traits[key] = value;
            })
        }
    };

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
        } catch (error: any) {
            // Try again in a few minutes rather than on the very next read, which would hit an API
            // that is already refusing (often with a 429) once for every characteristic HomeKit reads.
            this.lastRefresh = Date.now() - Device.REFRESH_INTERVAL_MS + Device.REFRESH_RETRY_MS;
            if (isRateLimited(error)) {
                this.log.error(`Google rate-limited the GetDevice API (HTTP 429). Device state is refreshed periodically; the cached state is used until this clears — usually within a minute.`, this.getDisplayName());
            } else {
                this.log.error(`Could not execute device GET request: ${describeApiError(error)}`, this.getDisplayName());
            }
        }
    }

    async getTrait<T>(name: string): Promise<T | null> {
        const howLongAgo: number = Date.now() - this.lastRefresh;
        // Events keep the traits current, so a full refresh is only a once-a-day safety net. It runs
        // in the background: the cached traits are answered at once, because HomeKit reads arrive in
        // bursts and each one waiting on Google made them slow. One refresh is shared by every read
        // that finds it due; before, each read started its own and the burst drew 429s.
        if (howLongAgo > Device.REFRESH_INTERVAL_MS && !this.refreshing) {
            this.log.debug(`Last refresh for ${this.getDisplayName()} was ${howLongAgo/1000}s, refreshing.`)
            this.refreshing = this.refresh().finally(() => this.refreshing = undefined);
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
