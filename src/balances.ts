import { createPublicClient, http, parseUnits } from "viem";
import { celo } from "viem/chains";
import { CELO_RPC_URL, USDT, USDT_DECIMALS } from "./config.js";
import { loadEnv } from "./config.js";
import { loadAccount } from "./wallet.js";

const ERC20_BALANCE_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

loadEnv();
const account = loadAccount();
const client = createPublicClient({ chain: celo, transport: http(CELO_RPC_URL) });

const [celoWei, usdtAtomic] = await Promise.all([
  client.getBalance({ address: account.address }),
  client.readContract({ address: USDT, abi: ERC20_BALANCE_ABI, functionName: "balanceOf", args: [account.address] }),
]);

console.log(`wallet:  ${account.address}`);
console.log(`CELO:    ${(Number(celoWei) / 1e18).toFixed(6)} (gas; demo needs well under 0.05)`);
console.log(`USD₮:    ${((Number(usdtAtomic) / 10 ** USDT_DECIMALS)).toFixed(6)} (demo job budget cap is $0.20/day)`);
if (celoWei < parseUnits("0.01", 18)) console.log("note: CELO is low — claim the faucet drop (code PM2M4C) before registering.");
if (usdtAtomic === 0n) console.log("note: no USD₮ yet — claim the faucet drop (code QXO4ND) before running the job.");
