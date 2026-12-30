import * as flatbuffers from 'flatbuffers';
import { LoRAMode } from './lo-ramode.js';
export declare class LoRA {
    bb: flatbuffers.ByteBuffer | null;
    bb_pos: number;
    __init(i: number, bb: flatbuffers.ByteBuffer): LoRA;
    static getRootAsLoRA(bb: flatbuffers.ByteBuffer, obj?: LoRA): LoRA;
    static getSizePrefixedRootAsLoRA(bb: flatbuffers.ByteBuffer, obj?: LoRA): LoRA;
    file(): string | null;
    file(optionalEncoding: flatbuffers.Encoding): string | Uint8Array | null;
    weight(): number;
    mode(): LoRAMode;
    static startLoRA(builder: flatbuffers.Builder): void;
    static addFile(builder: flatbuffers.Builder, fileOffset: flatbuffers.Offset): void;
    static addWeight(builder: flatbuffers.Builder, weight: number): void;
    static addMode(builder: flatbuffers.Builder, mode: LoRAMode): void;
    static endLoRA(builder: flatbuffers.Builder): flatbuffers.Offset;
    static createLoRA(builder: flatbuffers.Builder, fileOffset: flatbuffers.Offset, weight: number, mode: LoRAMode): flatbuffers.Offset;
}
