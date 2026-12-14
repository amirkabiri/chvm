#pragma once
#include "command.hpp"
#include "host_lease.hpp"

namespace chvm::m70_helper {

// Add a binary entry point only in the reviewed packaging lane. Callbacks are
// a statically built worker, not a PATH lookup, process name, or user handler.
// Neither command obtains a pathname from argv or environment here.
template<class Worker>
int dispatch(int argc, const wchar_t* const* args, Worker& worker) {
  const auto operation = parse_process_args(argc, args);
  if (!operation) return 64;
  const auto host = chvm::m70_host::HostLease::current_user();
  if (*operation == Intent::install) return worker.install_m70(host);
  return worker.locate_m70(host);
}

}  // namespace chvm::m70_helper
