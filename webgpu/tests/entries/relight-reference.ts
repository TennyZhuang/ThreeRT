// The same camera, lights, geometry and colour transform as relight.ts.
// The path renderer accumulates a fresh still for each state.
import { PathTracedRenderer } from "@threert/three/path";
import { makeLightRoom, setupRoomView } from "./relight-room.ts";

declare const roomStep: number;
const room=makeLightRoom();
const renderer=new PathTracedRenderer();
room.state(roomStep,1);
setupRoomView(renderer,room.camera);
if (room.project().x>=-1 || !room.directBlocked()) throw Error("Invalid off-camera lighting fixture");
renderer.setAnimationLoop(()=>renderer.render(room.scene,room.camera));
