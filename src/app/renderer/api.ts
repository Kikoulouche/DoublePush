import type { Answer, Bridge, Failure, Input, Method, Outputs } from '../shared/contract';

declare global {
  interface Window {
    readonly doublepush: Bridge;
  }
}

export class CallError extends Error {
  readonly failure: Failure;

  constructor(failure: Failure) {
    super(failure.message);
    this.failure = failure;
  }
}

type Arguments<M extends Method> = undefined extends Input<M> ? [] : [input: Input<M>];

export async function call<M extends Method>(
  method: M,
  ...[input]: Arguments<M>
): Promise<Outputs[M]> {
  const answer = (await window.doublepush.call(method, input)) as Answer<M>;
  if ('failure' in answer) throw new CallError(answer.failure);
  return answer.ok;
}

export const failureOf = (error: unknown): Failure =>
  error instanceof CallError
    ? error.failure
    : { code: 'unknown', message: error instanceof Error ? error.message : String(error) };
