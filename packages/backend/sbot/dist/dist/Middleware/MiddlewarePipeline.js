"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MiddlewarePipeline = void 0;
class MiddlewarePipeline {
    stack = [];
    use(fn) {
        this.stack.push(fn);
        return this;
    }
    prepend(fn) {
        this.stack.unshift(fn);
        return this;
    }
    remove(fn) {
        const idx = this.stack.indexOf(fn);
        if (idx === -1)
            return false;
        this.stack.splice(idx, 1);
        return true;
    }
    async execute(ctx, final) {
        let index = -1;
        const dispatch = async (i) => {
            if (i <= index)
                throw new Error('next() called multiple times');
            index = i;
            if (i < this.stack.length) {
                await this.stack[i](ctx, () => dispatch(i + 1));
            }
            else {
                await final(ctx);
            }
        };
        await dispatch(0);
    }
}
exports.MiddlewarePipeline = MiddlewarePipeline;
