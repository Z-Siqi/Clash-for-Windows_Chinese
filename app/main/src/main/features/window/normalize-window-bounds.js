// @ts-check
"use strict";
/** @typedef {{x:number,y:number}} WindowPosition */
/** @typedef {WindowPosition & {width:number,height:number}} DisplayBounds */
/** @typedef {{screen:{getAllDisplays:()=>{bounds:DisplayBounds}[],getDisplayNearestPoint:(point:WindowPosition)=>{bounds:DisplayBounds}}}} WindowBoundsDependencies */

/** Keeps the saved origin when it belongs to a connected monitor. */
class WindowBoundsPolicy {
    /** @param {WindowBoundsDependencies} dependencies */
    constructor({ screen }) {
        this.screen = screen;
    }
    /** @param {WindowPosition} bounds */
    normalize(bounds) {
        const screen = this.screen;
        const { x: horizontalPosition, y: verticalPosition } = bounds;
        const containingDisplay = screen.getAllDisplays().find((display) => {
            const area = display.bounds;
            return (
                area &&
                horizontalPosition >= area.x &&
                horizontalPosition < area.x + area.width &&
                verticalPosition >= area.y &&
                verticalPosition < area.y + area.height
            );
        });

        if (!containingDisplay) {
            const nearest = screen.getDisplayNearestPoint({ x: horizontalPosition, y: verticalPosition }).bounds;
            if (nearest) return { x: nearest.x, y: nearest.y };
        }
        return { x: horizontalPosition, y: verticalPosition };
    }
}
/** @param {WindowBoundsDependencies} dependencies */
function createWindowBoundsNormalizer(dependencies) {
    const policy = new WindowBoundsPolicy(dependencies);
    return policy.normalize.bind(policy);
}
module.exports = { createWindowBoundsNormalizer, WindowBoundsPolicy };
