// Registers every route module. Order doesn't matter except that more specific paths must not be shadowed:
// the router picks the first path+method match, so static segments (e.g. /food/recent) are registered before /food/:id.
import "./misc";
import "./auth";
import "./mood";
import "./food";
import "./tracking";
import "./social";
import "./push";
import "./billing";
