import { prisma } from './db';
import { addMinutes } from './lib/time';

export interface ClockState {
  simulatedNow: Date | null;
  offsetMs: bigint;
  providerDown: boolean;
  forceInsufficientFunds: boolean;
  allowSelfApproval: boolean;
  pauseWorker: boolean;
}

export const clock = {
  async now(): Promise<Date> {
    const state = await prisma.simulationState.findUnique({ where: { id: 'singleton' } });
    if (state?.simulatedNow) return state.simulatedNow;
    return new Date(Date.now() + Number(state?.offsetMs ?? 0n));
  },

  async state(): Promise<ClockState> {
    const state = await prisma.simulationState.upsert({
      where: { id: 'singleton' },
      update: {},
      create: { id: 'singleton' },
    });
    return {
      simulatedNow: state.simulatedNow,
      offsetMs: state.offsetMs,
      providerDown: state.providerDown,
      forceInsufficientFunds: state.forceInsufficientFunds,
      allowSelfApproval: state.allowSelfApproval,
      pauseWorker: state.pauseWorker,
    };
  },

  async setSimulated(date: Date): Promise<ClockState> {
    await prisma.simulationState.upsert({
      where: { id: 'singleton' },
      update: { simulatedNow: date },
      create: { id: 'singleton', simulatedNow: date },
    });
    return this.state();
  },

  async advance(ms: number): Promise<ClockState> {
    const current = await this.now();
    return this.setSimulated(new Date(current.getTime() + ms));
  },

  async reset(): Promise<ClockState> {
    await prisma.simulationState.upsert({
      where: { id: 'singleton' },
      update: {
        simulatedNow: null,
        offsetMs: 0n,
        providerDown: false,
        forceInsufficientFunds: false,
        pauseWorker: false,
        allowSelfApproval: false,
      },
      create: { id: 'singleton' },
    });
    return this.state();
  },

  async setFlag(flag: 'providerDown' | 'forceInsufficientFunds' | 'allowSelfApproval' | 'pauseWorker', value: boolean) {
    await prisma.simulationState.upsert({
      where: { id: 'singleton' },
      update: { [flag]: value },
      create: { id: 'singleton', [flag]: value },
    });
    return this.state();
  },

  async advanceMinutes(minutes: number): Promise<ClockState> {
    return this.advance(addMinutes(await this.now(), minutes).getTime() - (await this.now()).getTime());
  },
};
