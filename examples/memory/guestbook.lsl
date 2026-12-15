// Keeps the names of the last 10 visitors who touched the prim. When the
// owner touches it, it says how much memory it uses and its limit.

list guests;

default
{
    touch_start(integer num)
    {
        if (llDetectedKey(0) == llGetOwner())
        {
            llOwnerSay((string)llGetUsedMemory() + " of " + (string)llGetMemoryLimit());
            return;
        }
        string name = llDetectedName(0);
        if (llListFindList(guests, [name]) == -1)
            guests = llList2List(guests + name, -10, -1);
    }
}
