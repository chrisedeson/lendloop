import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";

// Signed-out visitors are sent to sign-in before these pages load. This is a
// convenience only: the real access checks live in the Convex functions.
const isSignedInArea = createRouteMatcher([
  "/tools(.*)",
  "/my(.*)",
  "/admin(.*)",
]);

export default clerkMiddleware(async (auth, request) => {
  if (isSignedInArea(request)) await auth.protect();
});

export const config = {
  matcher: [
    // Skip Next.js internals and static files, unless found in search params
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // Always run for API routes and Clerk's frontend API proxy
    "/(api|trpc)(.*)",
    "/__clerk/(.*)",
  ],
};
