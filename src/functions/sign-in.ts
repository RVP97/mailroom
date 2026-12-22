import { createServerFn } from "@tanstack/react-start";
import { googleSignIn } from "@/server/auth";
import { systemEmailGoesTo } from "@/server/system-email";

/** The ways the sign-in page offers besides an emailed code and passkeys. */
export const signInOptionsFn = createServerFn({ method: "GET" }).handler(() => ({
	google: googleSignIn(),
	/** Where codes go: the same for every address, so it says nothing about who may sign in. */
	codesGoTo: systemEmailGoesTo(),
}));
